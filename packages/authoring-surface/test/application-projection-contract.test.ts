import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { authoredSiteHandleTag, parseAuthoredSiteHandle } from "@karst/atlas";
import { describe, expect, test } from "vitest";
import {
  APPLICATION_AREA_DIAGNOSTIC_REASONS_V1,
  APPLICATION_AREA_INFERENCE_RULES_V1,
  APPLICATION_EDGE_KINDS_V1,
  APPLICATION_INCOMPLETE_REASONS_V1,
  APPLICATION_MEMBERSHIP_RULES_V1,
  APPLICATION_NODE_ID_SCHEMA_V1,
  APPLICATION_NODE_KINDS_V1,
  APPLICATION_OPERATION_KINDS_V1,
  APPLICATION_REFACTOR_KINDS_V1,
  APPLICATION_READ_DEFINITIONS_V1,
  APPLICATION_READ_REQUEST_PROPERTIES_V1,
  APPLICATION_READ_RESULT_ARMS_V1,
  APPLICATION_WRITE_REQUEST_DEFINITIONS_V1,
  APPLICATION_WRITE_REQUEST_PROPERTIES_V1,
  APPLICATION_WRITE_RESULT_DEFINITIONS_V1,
  APPLICATION_WRITE_RESULT_PROPERTIES_V1,
  applicationCursorBasisIdV1,
  applicationModuleStemV1,
  decodeApplicationCursorV1,
  encodeApplicationCursorV1,
  formatApplicationNodeIdV1,
  isApplicationAreaSlugV1,
  isApplicationNodeIdV1,
  ownApplicationReadRequestV1,
  ownApplicationWriteRequestV1,
  parseApplicationNodeIdV1,
  type ApplicationAreaDiagnosticV1,
  type ApplicationNodeIdPartsV1,
  type ApplicationOverviewV1,
  type ApplicationReadResultV1,
  type ApplicationWriteResultV1,
} from "../src/application-projection-contract.js";
import {
  ownSourceTargetAttachmentDeclarationV1,
  type SourceTargetBasisV1,
} from "../src/source-target-contract.js";
import { isAppThemeColorV1 } from "../src/app-settings.js";
import { CATALOG_THEMES } from "@karst/catalog/themes";

const hex = (digit: string) => digit.repeat(32);
const basis = (seq: number): SourceTargetBasisV1 =>
  ({
    kind: "project",
    snapshot: {
      revision: 3,
      accepted: {
        acceptedRevisionId: `apr2_b3:${hex("a")}`,
        acceptedRecordId: `aprr3_b3:${hex("b")}`,
      },
      head: { sessionId: "s", walEpoch: "e", seq, projectId: `npr2_b3:${hex("c")}` },
      derivationContextId: `dc1_b3:${hex("d")}`,
    },
  }) as SourceTargetBasisV1;

describe("node ids", () => {
  const forms: readonly [string, ApplicationNodeIdPartsV1][] = [
    ["app", { form: "app" }],
    ["collection:todo", { form: "collection", name: "todo" }],
    ["collection:line items", { form: "collection", name: "line items" }],
    ["route:/", { form: "route", fullPath: "/" }],
    ["route:/users/:id", { form: "route", fullPath: "/users/:id" }],
    ["route:/users~layout", { form: "layout", fullPath: "/users" }],
    ["route:/~layout(app)", { form: "layout", fullPath: "/", group: "app" }],
    ["route:/~layout(auth)", { form: "layout", fullPath: "/", group: "auth" }],
    ["route:/~layout@0", { form: "layout", fullPath: "/", occurrence: [0] }],
    ["route:/admin~layout@0.12", { form: "layout", fullPath: "/admin", occurrence: [0, 12] }],
    ["route:/a%7Eb/50%25", { form: "route", fullPath: "/a~b/50%" }],
    ["route:/x%7Elayout~layout", { form: "layout", fullPath: "/x~layout" }],
    [
      "decl:routes/users/index#default",
      { form: "decl", stem: "routes/users/index", name: "default" },
    ],
    ["decl:customers#customers", { form: "decl", stem: "customers", name: "customers" }],
    [
      "decl:routes/(app)/[id]#UserPage",
      { form: "decl", stem: "routes/(app)/[id]", name: "UserPage" },
    ],
    ["decl:lib/format#$formatMoney", { form: "decl", stem: "lib/format", name: "$formatMoney" }],
    ["decl:todos.server#load", { form: "decl", stem: "todos.server", name: "load" }],
    // Outside src/ a stem keeps the path behind a leading slash; src/src/x.ts and src/foo.ts.tsx have ordinary stems.
    ["decl:/lib/badge#Badge", { form: "decl", stem: "/lib/badge", name: "Badge" }],
    ["decl:/main#main", { form: "decl", stem: "/main", name: "main" }],
    ["decl:src/x#x", { form: "decl", stem: "src/x", name: "x" }],
    ["decl:foo.ts#foo", { form: "decl", stem: "foo.ts", name: "foo" }],
    ["a:k3x9", { form: "assembly", id: "a:k3x9" }],
    ["area:customers", { form: "area", slug: "customers" }],
    ["area:vip-customers2", { form: "area", slug: "vip-customers2" }],
    ["area:x", { form: "area", slug: "x" }],
  ];
  test.each(forms)("%s round trips", (id, parts) => {
    expect(parseApplicationNodeIdV1(id)).toEqual(parts);
    expect(formatApplicationNodeIdV1(parts)).toBe(id);
    expect(isApplicationNodeIdV1(id)).toBe(true);
  });

  test("a module's stem drops its extension and a leading src/, keeps index, and spells other paths with a leading slash", () => {
    expect(applicationModuleStemV1("src/customers/customer-list.tsx")).toBe(
      "customers/customer-list",
    );
    expect(applicationModuleStemV1("src/customers/index.ts")).toBe("customers/index");
    expect(applicationModuleStemV1("src/customers.ts")).toBe("customers");
    expect(applicationModuleStemV1("lib/badge.tsx")).toBe("/lib/badge");
    expect(applicationModuleStemV1("app/main.tsx")).toBe("/app/main");
    expect(applicationModuleStemV1("src/src/x.ts")).toBe("src/x");
    expect(applicationModuleStemV1("src/foo.ts.tsx")).toBe("foo.ts");
    expect(applicationModuleStemV1("src/types.d.ts")).toBeUndefined();
    expect(applicationModuleStemV1("../a.ts")).toBeUndefined();
  });

  test("a page and the layout at the same full path, and an escaped look-alike, are distinct ids", () => {
    const ids = [
      { form: "route", fullPath: "/x" },
      { form: "layout", fullPath: "/x" },
      { form: "route", fullPath: "/x~layout" },
      { form: "layout", fullPath: "/x", group: "g" },
      { form: "layout", fullPath: "/x", occurrence: [1] },
    ] as const;
    expect(new Set(ids.map(formatApplicationNodeIdV1)).size).toBe(ids.length);
  });

  test.each([
    "",
    "App",
    "app:",
    "collection:",
    "route:",
    "route:users",
    "route:/users/",
    "route://",
    "route:/a//b",
    "route:/a~b",
    "route:/a%7eb",
    "route:/a%41",
    "route:/~layout()",
    "route:/~layout(-x)",
    "route:/~layout(a b)",
    "route:/~layout@",
    "route:/~layout@01",
    "route:/~layout@0.",
    "route:/~layout@-1",
    "route:/~layout(a)@0",
    "route:/~layouts",
    "route:/~page",
    "decl:a",
    "decl:a#",
    "decl:#Name",
    "decl:/#A",
    "decl:/src/a#A",
    "decl://a#A",
    "decl:/a/#A",
    "decl:./a#A",
    "decl:../a#A",
    "decl:a/#A",
    "decl:a//b#A",
    "decl:a\\b#A",
    "decl:a#a.b",
    "decl:a#a#b",
    "decl:a#1x",
    "a:",
    "a:K3",
    "i:k3x9",
    "screen:x",
    "area:",
    "area:Customers",
    "area:1x",
    "area:-x",
    "area:a_b",
    "area:a b",
    "area:a.b",
    "area:é",
    "Area:x",
  ])("%j is no node id", (id) => {
    expect(parseApplicationNodeIdV1(id)).toBeUndefined();
    expect(isApplicationNodeIdV1(id)).toBe(false);
  });

  test("the formatter refuses parts no id spells", () => {
    for (const parts of [
      { form: "collection", name: "" },
      { form: "route", fullPath: "users" },
      { form: "route", fullPath: "/a/" },
      { form: "layout", fullPath: "/", group: "a", occurrence: [0] },
      { form: "layout", fullPath: "/", group: "(a)" },
      { form: "layout", fullPath: "/", occurrence: [] },
      { form: "layout", fullPath: "/", occurrence: [-1] },
      { form: "decl", stem: "a", name: "a b" },
      { form: "decl", stem: "/src/a", name: "A" },
      { form: "decl", stem: "/", name: "A" },
      { form: "assembly", id: "i:x" },
      { form: "area", slug: "" },
      { form: "area", slug: "Customers" },
      { form: "area", slug: "a_b" },
    ] as const) {
      expect(() => formatApplicationNodeIdV1(parts as ApplicationNodeIdPartsV1)).toThrow(TypeError);
    }
  });

  test("the id schema admits the parsed forms and refuses the others", () => {
    const valid = new AjvJsonSchemaValidator().getValidator(APPLICATION_NODE_ID_SCHEMA_V1 as never);
    for (const [id] of forms) expect(valid(id).valid).toBe(true);
    for (const id of [
      "route:/a/",
      "route:/a~b",
      "route:/~layout(a)@0",
      "decl:a#1x",
      "a:K3",
      "screen:x",
      "area:",
      "area:A",
      "area:a_b",
    ]) {
      expect(valid(id).valid).toBe(false);
    }
  });

  test("a slug is a lowercase letter, then lowercase letters, digits and hyphens", () => {
    for (const slug of ["a", "customers", "vip-customers", "a1", "a-"])
      expect(isApplicationAreaSlugV1(slug)).toBe(true);
    for (const slug of ["", "A", "1a", "-a", "a_b", "a b", "ä", 1, null])
      expect(isApplicationAreaSlugV1(slug)).toBe(false);
  });
});

describe("cursors", () => {
  test("a cursor round trips its basis and offset for its own scope only", () => {
    const cursor = encodeApplicationCursorV1(basis(1), { kind: "screen" }, 40);
    expect(cursor).toMatch(/^ap1_[A-Za-z0-9_-]+$/u);
    expect(decodeApplicationCursorV1(cursor, { kind: "screen" })).toEqual({
      basis: applicationCursorBasisIdV1(basis(1)),
      offset: 40,
    });
    expect(decodeApplicationCursorV1(cursor, { kind: "component" })).toBeUndefined();
    expect(decodeApplicationCursorV1(cursor, { node: "decl:a#A" })).toBeUndefined();
    const edges = encodeApplicationCursorV1(basis(1), { node: "route:/café" }, 3);
    expect(decodeApplicationCursorV1(edges, { node: "route:/café" })?.offset).toBe(3);
  });

  test("area and unassigned cursors continue their own scope only", () => {
    const area = encodeApplicationCursorV1(basis(1), { area: "customers" }, 7);
    const unassigned = encodeApplicationCursorV1(basis(1), { unassigned: true }, 9);
    expect(decodeApplicationCursorV1(area, { area: "customers" })?.offset).toBe(7);
    expect(decodeApplicationCursorV1(unassigned, { unassigned: true })?.offset).toBe(9);
    for (const scope of [
      { area: "deals" },
      { unassigned: true },
      { node: "area:customers" },
      { kind: "area" },
    ] as const) {
      expect(decodeApplicationCursorV1(area, scope)).toBeUndefined();
    }
    expect(decodeApplicationCursorV1(unassigned, { area: "customers" })).toBeUndefined();
  });

  test("the basis id tells bases apart", () => {
    expect(applicationCursorBasisIdV1(basis(1))).toMatch(/^b3:[0-9a-f]{32}$/u);
    expect(applicationCursorBasisIdV1(basis(2))).not.toBe(applicationCursorBasisIdV1(basis(1)));
    const decoded = decodeApplicationCursorV1(
      encodeApplicationCursorV1(basis(1), { kind: "code" }, 1),
      { kind: "code" },
    );
    expect(decoded?.basis).not.toBe(applicationCursorBasisIdV1(basis(2)));
  });

  test("altered or foreign cursors do not decode", () => {
    const cursor = encodeApplicationCursorV1(basis(1), { kind: "screen" }, 40);
    const payload = (value: unknown) =>
      `ap1_${Buffer.from(JSON.stringify(value)).toString("base64url")}`;
    const id = applicationCursorBasisIdV1(basis(1));
    for (const bad of [
      "",
      "ap1_",
      cursor.slice(4),
      `${cursor}=`,
      `${cursor.slice(0, -1)}!`,
      payload({ offset: 40, kind: "screen", basis: id }),
      payload({ basis: id, kind: "screen", offset: -1 }),
      payload({ basis: id, kind: "screen", offset: 1.5 }),
      payload({ basis: "b3:x", kind: "screen", offset: 1 }),
      payload({ basis: id, extra: 1, kind: "screen", offset: 1 }),
      payload({ basis: id, offset: 1 }),
      "ap1_bm90IGpzb24",
    ]) {
      expect(decodeApplicationCursorV1(bad, { kind: "screen" })).toBeUndefined();
    }
    expect(() => encodeApplicationCursorV1(basis(1), { kind: "screen" }, -1)).toThrow(TypeError);
    expect(
      decodeApplicationCursorV1(encodeApplicationCursorV1(basis(1), { kind: "screen" }, 0), {
        kind: "screen",
      })?.offset,
    ).toBe(0);
  });
});

describe("requests", () => {
  const cursor = encodeApplicationCursorV1(basis(1), { kind: "screen" }, 25);
  const edgeCursor = encodeApplicationCursorV1(basis(1), { node: "decl:a#A" }, 25);
  const decoded = { basis: applicationCursorBasisIdV1(basis(1)), offset: 25 };

  const areaCursor = encodeApplicationCursorV1(basis(1), { area: "customers" }, 25);
  const unassignedCursor = encodeApplicationCursorV1(basis(1), { unassigned: true }, 25);

  test("references own as a node's request without a cursor, and parameter belongs to it", () => {
    expect(ownApplicationReadRequestV1({ node: "decl:ui/card#Card", references: true })).toEqual({
      view: "references",
      node: "decl:ui/card#Card",
    });
    expect(
      ownApplicationReadRequestV1({ node: "decl:a#f", references: true, parameter: "width" }),
    ).toEqual({ view: "references", node: "decl:a#f", parameter: "width" });
    expect(ownApplicationReadRequestV1({ node: "collection:tasks", references: true })).toEqual({
      view: "references",
      node: "collection:tasks",
    });
  });

  test("attachments own as a declaration node's request without a cursor", () => {
    expect(ownApplicationReadRequestV1({ node: "decl:ui/card#Card", attachments: true })).toEqual({
      view: "attachments",
      node: "decl:ui/card#Card",
    });
  });

  test("a node read owns its requested lists, and its cursor continues them only", () => {
    const lists = { elements: true, locals: true, fills: true } as const;
    const listCursor = encodeApplicationCursorV1(basis(1), { node: "decl:a#A", ...lists }, 25);
    expect(ownApplicationReadRequestV1({ node: "decl:a#A", ...lists })).toEqual({
      view: "detail",
      node: "decl:a#A",
      ...lists,
    });
    expect(ownApplicationReadRequestV1({ node: "decl:a#A", ...lists, cursor: listCursor })).toEqual(
      { view: "detail", node: "decl:a#A", ...lists, cursor: decoded },
    );
    for (const request of [
      { node: "decl:a#A", cursor: listCursor },
      { node: "decl:a#A", elements: true, cursor: listCursor },
      { node: "decl:a#A", ...lists, values: true, cursor: listCursor },
      { node: "decl:a#A", ...lists, cursor: edgeCursor },
    ])
      expect(refusal(request).repair.params.field).toBe("cursor");
  });

  test("the five forms own exactly", () => {
    expect(ownApplicationReadRequestV1({})).toEqual({ view: "overview" });
    expect(ownApplicationReadRequestV1({ node: "area:customers" })).toEqual({
      view: "detail",
      node: "area:customers",
    });
    expect(ownApplicationReadRequestV1({ kind: "area" })).toEqual({ view: "list", kind: "area" });
    expect(ownApplicationReadRequestV1({ area: "customers" })).toEqual({
      view: "area",
      area: "customers",
    });
    expect(ownApplicationReadRequestV1({ area: "customers", cursor: areaCursor })).toEqual({
      view: "area",
      area: "customers",
      cursor: decoded,
    });
    expect(ownApplicationReadRequestV1({ unassigned: true })).toEqual({ view: "unassigned" });
    expect(ownApplicationReadRequestV1({ unassigned: true, cursor: unassignedCursor })).toEqual({
      view: "unassigned",
      cursor: decoded,
    });
    expect(ownApplicationReadRequestV1({ node: "decl:a#A" })).toEqual({
      view: "detail",
      node: "decl:a#A",
    });
    expect(ownApplicationReadRequestV1({ node: "decl:a#A", cursor: edgeCursor })).toEqual({
      view: "detail",
      node: "decl:a#A",
      cursor: decoded,
    });
    expect(ownApplicationReadRequestV1({ kind: "screen" })).toEqual({
      view: "list",
      kind: "screen",
    });
    expect(ownApplicationReadRequestV1({ kind: "screen", cursor })).toEqual({
      view: "list",
      kind: "screen",
      cursor: decoded,
    });
  });

  const refusal = (request: unknown) => {
    try {
      ownApplicationReadRequestV1(request);
    } catch (error) {
      return error as { code: string; repair: { id: string; params: Record<string, unknown> } };
    }
    throw new Error("expected a refusal");
  };
  test.each([
    ["not an object", null, undefined],
    ["an array", [], undefined],
    ["an unknown field", { kind: "screen", limit: 5 }, "limit"],
    ["node and kind", { node: "decl:a#A", kind: "screen" }, "kind"],
    ["a lone cursor", { cursor }, "cursor"],
    ["a malformed node id", { node: "src/a.tsx#A" }, "node"],
    ["a declaration id naming a src/ module by its slash form", { node: "decl:/src/a#A" }, "node"],
    ["app as a node", { node: "app" }, "node"],
    ["an unknown kind", { kind: "page" }, "kind"],
    ["a non-string cursor", { kind: "screen", cursor: 25 }, "cursor"],
    ["a malformed cursor", { kind: "screen", cursor: "ap1_x" }, "cursor"],
    ["another kind's cursor", { kind: "component", cursor }, "cursor"],
    ["a kind cursor on a node", { node: "decl:a#A", cursor }, "cursor"],
    ["another node's cursor", { node: "decl:a#B", cursor: edgeCursor }, "cursor"],
    ["area and kind", { area: "customers", kind: "screen" }, "area"],
    ["node and area", { node: "decl:a#A", area: "customers" }, "area"],
    ["area and unassigned", { area: "customers", unassigned: true }, "unassigned"],
    ["an area id as the area", { area: "area:customers" }, "area"],
    ["an area slug outside the grammar", { area: "Customers" }, "area"],
    ["a non-string area", { area: 1 }, "area"],
    ["unassigned false", { unassigned: false }, "unassigned"],
    ["a malformed area node id", { node: "area:Customers" }, "node"],
    ["another area's cursor", { area: "deals", cursor: areaCursor }, "cursor"],
    ["a kind cursor on an area", { area: "customers", cursor }, "cursor"],
    ["an area cursor on unassigned", { unassigned: true, cursor: areaCursor }, "cursor"],
    ["an unassigned cursor on a kind", { kind: "screen", cursor: unassignedCursor }, "cursor"],
    ["a lone area cursor", { cursor: areaCursor }, "cursor"],
    ["references without a node", { references: true }, "references"],
    ["references on a kind", { kind: "code", references: true }, "references"],
    ["parameter without a node", { parameter: "width" }, "parameter"],
    ["parameter without references", { node: "decl:a#f", parameter: "width" }, "parameter"],
    ["references false", { node: "decl:a#f", references: false }, "references"],
    [
      "references with a cursor",
      {
        node: "decl:a#f",
        references: true,
        cursor: encodeApplicationCursorV1(basis(1), { node: "decl:a#f" }, 1),
      },
      "cursor",
    ],
    ["references of a route", { node: "route:/todos", references: true }, "node"],
    ["references of an area", { node: "area:customers", references: true }, "node"],
    ["an empty parameter", { node: "decl:a#f", references: true, parameter: "" }, "parameter"],
    ["a non-string parameter", { node: "decl:a#f", references: true, parameter: 1 }, "parameter"],
    ["attachments without a node", { attachments: true }, "attachments"],
    ["attachments on a kind", { kind: "code", attachments: true }, "attachments"],
    ["attachments false", { node: "decl:a#f", attachments: false }, "attachments"],
    [
      "attachments with references",
      { node: "decl:a#f", attachments: true, references: true },
      "attachments",
    ],
    [
      "attachments with a parameter",
      { node: "decl:a#f", attachments: true, parameter: "width" },
      "attachments",
    ],
    [
      "attachments with a cursor",
      {
        node: "decl:a#f",
        attachments: true,
        cursor: encodeApplicationCursorV1(basis(1), { node: "decl:a#f" }, 1),
      },
      "cursor",
    ],
    ["attachments of a collection", { node: "collection:tasks", attachments: true }, "node"],
    ["elements without a node", { elements: true }, "elements"],
    ["fills on a kind", { kind: "code", fills: true }, "fills"],
    ["values false", { node: "decl:a#f", values: false }, "values"],
    ["locals as a number", { node: "decl:a#f", locals: 1 }, "locals"],
    [
      "elements with references",
      { node: "decl:a#f", references: true, elements: true },
      "elements",
    ],
    ["fills with attachments", { node: "decl:a#f", attachments: true, fills: true }, "fills"],
    ["attachments of a route", { node: "route:/todos", attachments: true }, "node"],
  ])("%s refuses KST_SOURCE_REQUEST_INVALID request-shape", (_, request, field) => {
    const error = refusal(request);
    expect(error.code).toBe("KST_SOURCE_REQUEST_INVALID");
    expect(error.repair).toMatchObject({
      id: "fix-source-request",
      params: { component: "application_read", reason: "request-shape" },
    });
    expect(error.repair.params.field).toBe(field);
  });
});

describe("schemas", () => {
  const validator = new AjvJsonSchemaValidator();
  const closed = (properties: object, required: readonly string[]) => ({
    type: "object",
    properties,
    required,
    additionalProperties: false,
  });
  const schema = {
    type: "object",
    anyOf: Object.values(APPLICATION_READ_RESULT_ARMS_V1).map((arm) =>
      closed(arm.properties, arm.required),
    ),
    $defs: APPLICATION_READ_DEFINITIONS_V1,
  };
  const valid = (value: unknown) => validator.getValidator(schema as never)(value).valid;
  const handle = `b3:${hex("e")}:src/a.tsx#A:s0`;
  const overview: ApplicationOverviewV1 = {
    outcome: "overview",
    incomplete: ["route-gap"],
    nodes: [
      {
        id: "collection:todo",
        kind: "collection",
        name: "todo",
        generatedBy: { instance: "i:k1", item: "library:CollectionPreset" },
        fields: [
          { name: "title", type: "text", required: true, unique: true },
          { name: "owner", type: "relationship", collection: "user" },
          { name: "notes", type: "join", collection: "note", on: "todo", hasMany: false },
        ],
      },
      { id: "collection:user", kind: "collection", name: "user", fields: [] },
      { id: "route:/~layout", kind: "route", name: "/" },
      { id: "route:/todos", kind: "route", name: "todos", incomplete: ["dynamic-component"] },
      {
        id: "decl:a#A",
        kind: "screen",
        name: "A",
        assembly: "a:k2",
        generatedBy: { instance: "i:k3", item: "library:ListPage" },
      },
      { id: "decl:Layout#Layout", kind: "shell", name: "Layout" },
      {
        id: "a:k2",
        kind: "assembly",
        name: "CrudStarter",
        blueprint: { name: "CrudStarter", version: `v:${hex("1")}` },
        integrity: "clean",
      },
    ],
    edges: [
      { kind: "contains", from: "route:/~layout", to: "route:/todos" },
      { kind: "renders", from: "route:/~layout", to: "decl:Layout#Layout" },
      {
        kind: "relates",
        from: "collection:todo",
        to: "collection:user",
        name: "owner",
        cardinality: "one",
        join: "todos",
      },
    ],
    truncated: [
      {
        kind: "code",
        omitted: 12,
        continuation: {
          kind: "code",
          cursor: encodeApplicationCursorV1(basis(1), { kind: "code" }, 30),
        },
      },
    ],
    omittedEdges: 4,
    areaDiagnostics: [],
    omittedAreaDiagnostics: 0,
  };
  const diagnostics: readonly ApplicationAreaDiagnosticV1[] = [
    {
      code: "KST_AREA_INCONSISTENT",
      reason: "malformed-record",
      nodes: [],
      paths: ["src/areas/deals.area.ts"],
      repair: { id: "edit-area-record-by-hand", params: { path: "src/areas/deals.area.ts" } },
    },
    {
      code: "KST_AREA_INCONSISTENT",
      reason: "near-duplicate-slug",
      nodes: ["area:customer", "area:customers"],
      repair: {
        id: "apply-application-operation",
        params: { operation: "member.move", node: "decl:a#A", area: "customers" },
      },
    },
    {
      code: "KST_AREA_INCONSISTENT",
      reason: "parent-cycle",
      nodes: ["area:a", "area:b"],
      repair: {
        id: "apply-application-operation",
        params: { operation: "area.update", area: "b", parent: null },
      },
    },
    {
      code: "KST_AREA_INCONSISTENT",
      reason: "conflicting-module-default",
      nodes: ["decl:a#A"],
      paths: ["src/a.tsx"],
      repair: {
        id: "apply-application-operation",
        params: { operation: "member.tag", module: "a" },
      },
    },
  ];
  const areas: ApplicationOverviewV1 = {
    ...overview,
    nodes: [
      { id: "area:crm", kind: "area", name: "CRM", memberCount: 3 },
      {
        id: "area:customers",
        kind: "area",
        name: "Customers",
        description: "People we sell to.",
        memberCount: 2,
      },
      {
        id: "collection:customers",
        kind: "collection",
        name: "customers",
        fields: [],
        area: "customers",
      },
      {
        id: "route:/customers",
        kind: "route",
        name: "/customers",
        area: "customers",
        areaInferred: { rule: "renders", via: ["decl:customers/list#List"] },
      },
      { id: "decl:customers/list#List", kind: "screen", name: "List", area: "customers" },
      {
        id: "decl:customers/picker#Picker",
        kind: "component",
        name: "Picker",
        area: "customers",
        areaInferred: {
          rule: "data-affinity",
          via: ["collection:customers", "decl:customers/api#query"],
        },
      },
      {
        id: "decl:/lib/format#formatMoney",
        kind: "code",
        name: "formatMoney",
        declaration: "function",
        areaCandidates: ["customers", "deals"],
      },
      {
        id: "a:k2",
        kind: "assembly",
        name: "Crud",
        blueprint: { name: "Crud", version: `v:${hex("1")}` },
        integrity: "clean",
        area: "crm",
      },
    ],
    edges: [
      { kind: "contains", from: "area:crm", to: "area:customers" },
      {
        kind: "uses",
        from: "decl:deals/a#A",
        to: "decl:customers/picker#Picker",
        note: "non-provided",
      },
    ],
    areaDiagnostics: diagnostics,
    omittedAreaDiagnostics: 2,
  };
  const areaDetail: ApplicationReadResultV1 = {
    outcome: "read",
    node: { id: "area:customers", kind: "area", name: "Customers", memberCount: 2 },
    edges: [{ kind: "contains", from: "area:crm", to: "area:customers" }],
    sites: [],
    record: "src/areas/customers.area.ts",
    areaDiagnostics: [diagnostics[1]!],
  };
  const areaPage: ApplicationReadResultV1 = {
    outcome: "listed",
    area: "customers",
    rows: [{ id: "decl:customers/list#List", kind: "screen", name: "List", area: "customers" }],
    edges: [{ kind: "renders", from: "route:/customers", to: "decl:customers/list#List" }],
    external: [
      { id: "route:/customers", kind: "route", area: "customers" },
      { id: "decl:/lib/format#formatMoney", kind: "code" },
    ],
    omittedEdges: 1,
    continuation: {
      area: "customers",
      cursor: encodeApplicationCursorV1(basis(1), { area: "customers" }, 1),
    },
  };
  const unassignedPage: ApplicationReadResultV1 = {
    outcome: "listed",
    unassigned: true,
    rows: [
      {
        id: "decl:/lib/format#formatMoney",
        kind: "code",
        name: "formatMoney",
        declaration: "function",
        areaCandidates: ["customers", "deals"],
      },
    ],
    edges: [],
    external: [],
    omittedEdges: 0,
    continuation: {
      unassigned: true,
      cursor: encodeApplicationCursorV1(basis(1), { unassigned: true }, 1),
    },
  };
  // The served form: the tool spells authored site addresses as handles.
  const detail = {
    outcome: "read",
    node: { id: "decl:a#A", kind: "screen", name: "A" },
    member: "ARow",
    edges: [
      { kind: "reads", from: "decl:a#A", to: "collection:todo" },
      { kind: "renders", from: "route:/todos", to: "decl:a#A" },
    ],
    counts: { elements: 3, values: 0, locals: 1 },
    continuation: {
      node: "decl:a#A",
      fills: true,
      cursor: encodeApplicationCursorV1(basis(1), { node: "decl:a#A", fills: true }, 2),
    },
    signature: {
      parameters: ["props: Props"],
      returnType: "JSX.Element",
      async: false,
      exported: true,
    },
    doc: "The list.",
    generatedBy: {
      instance: "i:k3",
      item: "library:ListPage",
      version: `v:${hex("2")}`,
      fills: { collection: { kind: "literal", value: "todo" } },
      status: { integrity: "diverged", item: "resolved", upgrade: "none" },
      assembly: { id: "a:k2", part: "list" },
      members: [{ key: "c:x1", use: 0, path: "src/a.tsx", name: "ARow" }],
    },
    sites: [
      handle,
      {
        kind: "route",
        path: "src/routes.tsx",
        fullPath: "/todos",
        sourceHash: `b3:${hex("f")}`,
        occurrence: [0, 1],
      },
    ],
  };
  const collection: ApplicationReadResultV1 = {
    outcome: "read",
    node: {
      id: "collection:todo",
      kind: "collection",
      name: "todo",
      fields: [{ name: "title", type: "text", required: true }],
    },
    edges: [
      {
        kind: "relates",
        from: "collection:todo",
        to: "collection:todo",
        name: "parent",
        cardinality: "one",
      },
    ],
    fields: [
      { name: "title", type: "text", required: true },
      {
        name: "state",
        type: "enum",
        values: ["open", "done"],
        colors: { done: "green" },
        default: "open",
      },
    ],
    sites: [],
  };
  const listed: ApplicationReadResultV1 = {
    outcome: "listed",
    kind: "code",
    rows: [{ id: "decl:types#Props", kind: "code", name: "Props", declaration: "type" }],
  };

  const references = {
    outcome: "references",
    node: "decl:ui/card#Card",
    name: "Card",
    proven: {
      count: 3,
      omitted: 1,
      modules: [
        {
          path: "src/pages/home.tsx",
          sites: [
            { line: 1, text: 'import { Card } from "../ui/card";', kind: "import", renamed: true },
            { line: 6, text: '<Card title="New" />', kind: "jsx", renamed: true, owner: "Home" },
          ],
        },
      ],
    },
    unproven: {
      count: 1,
      omitted: 0,
      modules: [
        {
          path: "src/lazy.ts",
          sites: [
            {
              line: 1,
              text: 'export const load = () => import("./ui/card");',
              reason: "dynamic-import",
              owner: "load",
            },
          ],
        },
      ],
    },
  };

  const attachments = {
    outcome: "attachments",
    node: "decl:orders#OrdersRow",
    base: {
      acceptedRevisionId: `apr2_b3:${hex("1")}`,
      acceptedRecordId: `aprr3_b3:${hex("2")}`,
      rosterId: `b3:${hex("3")}`,
    },
    declarations: [
      {
        declaration: "src/orders.tsx#OrdersRow",
        anchors: [
          {
            address: handle,
            host: `b3:${hex("e")}:src/a.tsx#A:s1`,
            bindings: [
              {
                name: "editing",
                kind: "signal-getter",
                assignable: false,
                position: ["d0", "[0]"],
                targetable: true,
              },
            ],
            operations: [
              {
                kind: "insert-before",
                supported: false,
                refusal: {
                  code: "KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED",
                  reason: "fragment-sibling",
                },
              },
              { kind: "insert-after", supported: true, placement: "parent-tail" },
              { kind: "replace-handler", event: "onClick", supported: true },
              {
                kind: "replace-handler",
                supported: false,
                refusal: { code: "KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED", reason: "spread" },
              },
            ],
          },
        ],
      },
    ],
    unavailable: [{ reason: "unknown-anchor", count: 2 }],
  };

  test("every outcome validates", () => {
    for (const value of [
      overview,
      detail,
      collection,
      listed,
      areas,
      areaDetail,
      areaPage,
      unassignedPage,
      references,
      attachments,
      { ...(({ unavailable: _unavailable, ...rest }) => rest)(attachments), declarations: [] },
      {
        ...attachments,
        declarations: [
          {
            ...attachments.declarations[0],
            anchors: [{ ...attachments.declarations[0]!.anchors[0], host: null, bindings: [] }],
          },
        ],
      },
      {
        ...references,
        parameter: "title",
        proven: { count: 0, omitted: 0, modules: [] },
        unproven: { count: 0, omitted: 0, modules: [] },
      },
    ])
      expect(valid(value)).toBe(true);
  });

  test.each([
    [
      "a site without its kind",
      {
        ...references,
        proven: {
          ...references.proven,
          modules: [{ path: "a.ts", sites: [{ line: 1, text: "x", renamed: true }] }],
        },
      },
    ],
    [
      "a proven site with a reason",
      {
        ...references,
        proven: {
          ...references.proven,
          modules: [
            {
              path: "a.ts",
              sites: [
                { line: 1, text: "x", kind: "value", renamed: true, reason: "dynamic-import" },
              ],
            },
          ],
        },
      },
    ],
    [
      "an unknown site kind",
      {
        ...references,
        proven: {
          ...references.proven,
          modules: [{ path: "a.ts", sites: [{ line: 1, text: "x", kind: "read", renamed: true }] }],
        },
      },
    ],
    [
      "an unknown unproven reason",
      {
        ...references,
        unproven: {
          ...references.unproven,
          modules: [{ path: "a.ts", sites: [{ line: 1, text: "x", reason: "other" }] }],
        },
      },
    ],
    ["a list without its count", { ...references, proven: { omitted: 0, modules: [] } }],
    ["references without unproven", (({ unproven: _unproven, ...rest }) => rest)(references)],
    ["attachments without its base", (({ base: _base, ...rest }) => rest)(attachments)],
    [
      "attachments with a supported operation lacking its placement",
      {
        ...attachments,
        declarations: [
          {
            ...attachments.declarations[0],
            anchors: [
              {
                ...attachments.declarations[0]!.anchors[0],
                operations: [{ kind: "insert-after", supported: true }],
              },
            ],
          },
        ],
      },
    ],
    [
      "attachments with an unknown unavailable reason",
      { ...attachments, unavailable: [{ reason: "other", count: 1 }] },
    ],
    [
      "an unavailable reason with no count",
      { ...attachments, unavailable: [{ reason: "unknown-anchor", count: 0 }] },
    ],
    [
      "an anchor host given as an ordinal",
      {
        ...attachments,
        declarations: [
          {
            ...attachments.declarations[0],
            anchors: [{ ...attachments.declarations[0]!.anchors[0], host: 0 }],
          },
        ],
      },
    ],
    [
      "an anchor without its bindings",
      {
        ...attachments,
        declarations: [
          {
            ...attachments.declarations[0],
            anchors: [
              (({ bindings: _bindings, ...rest }) => rest)(
                attachments.declarations[0]!.anchors[0]!,
              ),
            ],
          },
        ],
      },
    ],
    [
      "bindings per declaration",
      {
        ...attachments,
        declarations: [{ ...attachments.declarations[0], hosts: [] }],
      },
    ],
    [
      "an anchor field that is not served",
      {
        ...attachments,
        declarations: [
          {
            ...attachments.declarations[0],
            anchors: [{ ...attachments.declarations[0]!.anchors[0], extra: 1 }],
          },
        ],
      },
    ],
  ])("%s is invalid", (_, value) => expect(valid(value)).toBe(false));

  test.each([
    ["an unknown top-level field", { ...listed, extra: 1 }],
    [
      "an unknown node field",
      {
        ...listed,
        rows: [
          {
            id: "decl:types#Props",
            kind: "code",
            name: "Props",
            declaration: "type",
            module: "src/types.ts",
          },
        ],
      },
    ],
    ["an unknown kind", { ...listed, kind: "page" }],
    [
      "a code node without its declaration",
      { ...listed, rows: [{ id: "decl:a#A", kind: "code", name: "A" }] },
    ],
    [
      "an unknown code declaration",
      { ...listed, rows: [{ id: "decl:a#A", kind: "code", name: "A", declaration: "enum" }] },
    ],
    [
      "a declaration on a component",
      { ...listed, rows: [{ id: "decl:a#A", kind: "component", name: "A", declaration: "value" }] },
    ],
    [
      "an unknown incomplete reason",
      {
        ...listed,
        rows: [
          {
            id: "decl:a#A",
            kind: "code",
            name: "A",
            declaration: "value",
            incomplete: ["catalog-unverified"],
          },
        ],
      },
    ],
    [
      "a repeated incomplete reason",
      {
        ...listed,
        rows: [
          {
            id: "decl:a#A",
            kind: "code",
            name: "A",
            declaration: "value",
            incomplete: ["drizzle", "drizzle"],
          },
        ],
      },
    ],
    [
      "an empty incomplete list",
      {
        ...listed,
        rows: [{ id: "decl:a#A", kind: "code", name: "A", declaration: "value", incomplete: [] }],
      },
    ],
    [
      "a declaration kind on a route id",
      { ...listed, rows: [{ id: "route:/", kind: "screen", name: "/" }] },
    ],
    [
      "a collection without its fields",
      {
        ...listed,
        kind: "collection",
        rows: [{ id: "collection:todo", kind: "collection", name: "todo" }],
      },
    ],
    [
      "a collection with a field count",
      {
        ...listed,
        kind: "collection",
        rows: [
          { id: "collection:todo", kind: "collection", name: "todo", fields: [], fieldCount: 0 },
        ],
      },
    ],
    [
      "a field with a kind for its type",
      { ...collection, fields: [{ name: "title", kind: "text", required: true }] },
    ],
    [
      "a field stating required: false",
      { ...collection, fields: [{ name: "title", type: "text", required: false }] },
    ],
    [
      "a route with a parent field",
      {
        ...listed,
        kind: "route",
        rows: [{ id: "route:/a", kind: "route", name: "/a", parent: null }],
      },
    ],
    [
      "an unknown edge kind",
      { ...detail, edges: [{ kind: "calls", from: "decl:a#A", to: "decl:b#b" }] },
    ],
    [
      "a relates edge without its name",
      {
        ...detail,
        edges: [{ kind: "relates", from: "collection:a", to: "collection:b", cardinality: "one" }],
      },
    ],
    [
      "a relationship name on another edge kind",
      {
        ...detail,
        edges: [{ kind: "uses", from: "decl:a#A", to: "decl:b#b", name: "x", cardinality: "one" }],
      },
    ],
    ["an overview with kind keys", { ...overview, collections: [] }],
    ["an overview without edges", (({ edges: _edges, ...rest }) => rest)(overview)],
    [
      "an overview without its omitted edge count",
      (({ omittedEdges: _omitted, ...rest }) => rest)(overview),
    ],
    ["a detail with relations", { ...detail, relations: [] }],
    [
      "an edge to a malformed id",
      { ...detail, edges: [{ kind: "uses", from: "decl:a#A", to: "src/b.ts#b" }] },
    ],
    ["a detail without sites", (({ sites: _sites, ...rest }) => rest)(detail)],
    [
      "a kind continuation on a detail",
      { ...detail, continuation: { kind: "code", cursor: "ap1_x" } },
    ],
    [
      "a detail continuation repeating a list as false",
      { ...detail, continuation: { node: "decl:a#A", elements: false, cursor: "ap1_x" } },
    ],
    ["a detail without a locals count", { ...detail, counts: { elements: 3, values: 0 } }],
    [
      "a truncation without omitted nodes",
      {
        ...overview,
        truncated: [{ kind: "code", omitted: 0, continuation: { kind: "code", cursor: "ap1_x" } }],
      },
    ],
    ["an overview without truncated", (({ truncated: _truncated, ...rest }) => rest)(overview)],
    [
      "an overview without area diagnostics",
      (({ areaDiagnostics: _diagnostics, ...rest }) => rest)(overview),
    ],
    [
      "an overview without its omitted diagnostic count",
      (({ omittedAreaDiagnostics: _omitted, ...rest }) => rest)(overview),
    ],
    [
      "an area node without its member count",
      { ...listed, kind: "area", rows: [{ id: "area:a", kind: "area", name: "A" }] },
    ],
    [
      "an area node with an area",
      {
        ...listed,
        kind: "area",
        rows: [{ id: "area:a", kind: "area", name: "A", memberCount: 0, area: "b" }],
      },
    ],
    [
      "an area node with a parent field",
      {
        ...listed,
        kind: "area",
        rows: [{ id: "area:a", kind: "area", name: "A", memberCount: 0, parent: "b" }],
      },
    ],
    [
      "an area kind on a declaration id",
      {
        ...listed,
        kind: "area",
        rows: [{ id: "decl:a#A", kind: "area", name: "A", memberCount: 0 }],
      },
    ],
    [
      "an area slug outside the grammar",
      {
        ...listed,
        rows: [
          { id: "decl:a#A", kind: "code", name: "A", declaration: "value", area: "Customers" },
        ],
      },
    ],
    [
      "an unknown inference rule",
      {
        ...listed,
        rows: [
          {
            id: "decl:a#A",
            kind: "code",
            name: "A",
            declaration: "value",
            area: "a",
            areaInferred: { rule: "tag", via: ["decl:b#B"] },
          },
        ],
      },
    ],
    [
      "an inference without via",
      {
        ...listed,
        rows: [
          {
            id: "decl:a#A",
            kind: "code",
            name: "A",
            declaration: "value",
            area: "a",
            areaInferred: { rule: "use-closure", via: [] },
          },
        ],
      },
    ],
    [
      "an inference as prose",
      {
        ...listed,
        rows: [
          {
            id: "decl:a#A",
            kind: "code",
            name: "A",
            declaration: "value",
            area: "a",
            areaInferred: "same module as B",
          },
        ],
      },
    ],
    [
      "a single area candidate",
      {
        ...listed,
        rows: [
          { id: "decl:a#A", kind: "code", name: "A", declaration: "value", areaCandidates: ["a"] },
        ],
      },
    ],
    [
      "another edge note",
      { ...detail, edges: [{ kind: "uses", from: "decl:a#A", to: "decl:b#b", note: "internal" }] },
    ],
    [
      "a note on a relates edge",
      {
        ...detail,
        edges: [
          {
            kind: "relates",
            from: "collection:a",
            to: "collection:b",
            name: "x",
            cardinality: "one",
            note: "non-provided",
          },
        ],
      },
    ],
    [
      "an unknown diagnostic reason",
      { ...overview, areaDiagnostics: [{ ...diagnostics[0]!, reason: "orphan" }] },
    ],
    [
      "a diagnostic of another code",
      {
        ...overview,
        areaDiagnostics: [{ ...diagnostics[0]!, code: "KST_RESET_MANAGED_DATABASE" }],
      },
    ],
    [
      "a diagnostic without nodes",
      { ...overview, areaDiagnostics: [(({ nodes: _nodes, ...rest }) => rest)(diagnostics[0]!)] },
    ],
    [
      "a diagnostic with a message",
      { ...overview, areaDiagnostics: [{ ...diagnostics[0]!, message: "x" }] },
    ],
    [
      "an operation name as a repair id",
      {
        ...overview,
        areaDiagnostics: [{ ...diagnostics[1]!, repair: { id: "member.move", params: {} } }],
      },
    ],
    [
      "a repair without its operation",
      {
        ...overview,
        areaDiagnostics: [
          {
            ...diagnostics[1]!,
            repair: { id: "apply-application-operation", params: { area: "a" } },
          },
        ],
      },
    ],
    [
      "a hand-edit repair without its path",
      {
        ...overview,
        areaDiagnostics: [
          { ...diagnostics[0]!, repair: { id: "edit-area-record-by-hand", params: {} } },
        ],
      },
    ],
    ["an empty diagnostic list on a detail", { ...areaDetail, areaDiagnostics: [] }],
    [
      "an area page without external",
      (({ external: _external, ...rest }) => rest)(
        areaPage as { external: unknown; omittedEdges: unknown },
      ),
    ],
    [
      "an area page without its omitted edge count",
      (({ omittedEdges: _omitted, ...rest }) => rest)(
        areaPage as { external: unknown; omittedEdges: unknown },
      ),
    ],
    ["an area page with a kind", { ...areaPage, kind: "screen" }],
    ["a page that is both an area and unassigned", { ...areaPage, unassigned: true }],
    [
      "an area page with an unassigned continuation",
      { ...areaPage, continuation: (unassignedPage as { continuation: object }).continuation },
    ],
    ["unassigned false", { ...unassignedPage, unassigned: false }],
    [
      "an external stub with a name",
      { ...areaPage, external: [{ id: "route:/customers", kind: "route", name: "/customers" }] },
    ],
  ])("%s does not validate", (_, value) => {
    expect(valid(value)).toBe(false);
  });

  test("the request properties admit the five wire forms' fields only", () => {
    const request = validator.getValidator(
      closed(APPLICATION_READ_REQUEST_PROPERTIES_V1, []) as never,
    );
    expect(request({ node: "decl:a#A", cursor: "ap1_x" }).valid).toBe(true);
    expect(request({ kind: "shell" }).valid).toBe(true);
    expect(request({ area: "customers", cursor: "ap1_x" }).valid).toBe(true);
    expect(request({ unassigned: true }).valid).toBe(true);
    expect(request({ kind: "page" }).valid).toBe(false);
    expect(request({ area: "Customers" }).valid).toBe(false);
    expect(request({ unassigned: false }).valid).toBe(false);
    expect(request({ limit: 1 }).valid).toBe(false);
  });

  test("the schema enums are the contract's", () => {
    const text = JSON.stringify([APPLICATION_READ_RESULT_ARMS_V1, APPLICATION_READ_DEFINITIONS_V1]);
    expect(text).toContain(JSON.stringify(APPLICATION_NODE_KINDS_V1));
    expect(text).toContain(JSON.stringify(APPLICATION_INCOMPLETE_REASONS_V1));
    expect(text).toContain(JSON.stringify(APPLICATION_AREA_INFERENCE_RULES_V1));
    expect(text).toContain(JSON.stringify(APPLICATION_AREA_DIAGNOSTIC_REASONS_V1));
    expect(text).toContain(JSON.stringify(APPLICATION_OPERATION_KINDS_V1));
    expect(JSON.stringify(APPLICATION_WRITE_RESULT_PROPERTIES_V1)).toContain(
      JSON.stringify(APPLICATION_MEMBERSHIP_RULES_V1),
    );
    // The edge arms split `relates` from the other kinds; together they are the contract's kinds.
    const edge = (
      APPLICATION_READ_RESULT_ARMS_V1.overview.properties.edges as {
        items: { anyOf: { properties: { kind: { enum?: string[]; const?: string } } }[] };
      }
    ).items;
    expect(
      edge.anyOf.flatMap((arm) => arm.properties.kind.enum ?? [arm.properties.kind.const!]),
    ).toEqual([...APPLICATION_EDGE_KINDS_V1.filter((kind) => kind !== "relates"), "relates"]);
  });
});

describe("application_write", () => {
  const refusal = (request: unknown) => {
    try {
      ownApplicationWriteRequestV1(request);
    } catch (error) {
      return error as { code: string; repair: { id: string; params: Record<string, unknown> } };
    }
    throw new Error("expected a refusal");
  };
  const operations = [
    { kind: "area.create", slug: "customers" },
    {
      kind: "area.create",
      slug: "contacts",
      name: "Contacts",
      description: "People at a customer.",
      parent: "customers",
      path: "lib/contacts.area.ts",
    },
    { kind: "area.update", area: "customers", slug: "clients" },
    { kind: "area.update", area: "customers", name: "Clients", description: null, parent: null },
    { kind: "member.tag", node: "decl:customers/list#List", area: "customers" },
    { kind: "member.tag", node: "collection:customers", area: "customers" },
    { kind: "member.tag", node: "a:k2", area: "crm" },
    { kind: "member.tag", module: "/lib/badge", area: "customers" },
    { kind: "member.untag", node: "decl:a#A" },
    { kind: "member.untag", module: "customers/index" },
    { kind: "member.move", node: "decl:a#A", area: "deals" },
    { kind: "member.move", module: "a", area: "deals" },
  ];

  test("every operation shape owns exactly, in order", () => {
    expect(ownApplicationWriteRequestV1({ operations })).toEqual({ operations });
  });

  test.each<readonly [string, unknown, string | undefined]>([
    ["not an object", null, undefined],
    ["an unknown request field", { operations: [operations[0]], metadata: {} }, "metadata"],
    ["no operations", {}, "operations"],
    ["an empty operation list", { operations: [] }, "operations"],
    ["operations that are not a list", { operations: operations[0] }, "operations"],
    ["an operation that is not an object", { operations: ["area.create"] }, "operations[0]"],
    [
      "an unknown operation kind",
      { operations: [{ kind: "area.merge", area: "a" }] },
      "operations[0].kind",
    ],
    ["an operation without a kind", { operations: [{ area: "a" }] }, "operations[0].kind"],
    // area.create
    [
      "area.create without a slug",
      { operations: [{ kind: "area.create", name: "A" }] },
      "operations[0].slug",
    ],
    [
      "area.create with an invalid slug",
      { operations: [{ kind: "area.create", slug: "Customers" }] },
      "operations[0].slug",
    ],
    [
      "area.create with an invalid parent",
      { operations: [{ kind: "area.create", slug: "a", parent: "B" }] },
      "operations[0].parent",
    ],
    [
      "area.create with a null parent",
      { operations: [{ kind: "area.create", slug: "a", parent: null }] },
      "operations[0].parent",
    ],
    [
      "area.create with an empty name",
      { operations: [{ kind: "area.create", slug: "a", name: " " }] },
      "operations[0].name",
    ],
    [
      "area.create with a non-text description",
      { operations: [{ kind: "area.create", slug: "a", description: 1 }] },
      "operations[0].description",
    ],
    [
      "area.create with a path outside the project",
      { operations: [{ kind: "area.create", slug: "a", path: "../a.area.ts" }] },
      "operations[0].path",
    ],
    [
      "area.create with a path that is no module",
      { operations: [{ kind: "area.create", slug: "a", path: "src/a.json" }] },
      "operations[0].path",
    ],
    [
      "area.create with a path in karst-programs/",
      { operations: [{ kind: "area.create", slug: "a", path: "karst-programs/a.area.ts" }] },
      "operations[0].path",
    ],
    [
      "area.create with an area field",
      { operations: [{ kind: "area.create", slug: "a", area: "b" }] },
      "operations[0].area",
    ],
    // area.update
    [
      "area.update without its area",
      { operations: [{ kind: "area.update", slug: "b" }] },
      "operations[0].area",
    ],
    [
      "area.update naming the area by id",
      { operations: [{ kind: "area.update", area: "area:a", name: "A" }] },
      "operations[0].area",
    ],
    [
      "area.update with nothing to change",
      { operations: [{ kind: "area.update", area: "a" }] },
      "operations[0]",
    ],
    [
      "area.update with a null slug",
      { operations: [{ kind: "area.update", area: "a", slug: null }] },
      "operations[0].slug",
    ],
    [
      "area.update with an invalid slug",
      { operations: [{ kind: "area.update", area: "a", slug: "b_c" }] },
      "operations[0].slug",
    ],
    [
      "area.update with an invalid parent",
      { operations: [{ kind: "area.update", area: "a", parent: "1x" }] },
      "operations[0].parent",
    ],
    [
      "area.update with an empty name",
      { operations: [{ kind: "area.update", area: "a", name: "" }] },
      "operations[0].name",
    ],
    [
      "area.update with a path",
      { operations: [{ kind: "area.update", area: "a", path: "src/a.area.ts" }] },
      "operations[0].path",
    ],
    // member operations
    ...(["member.tag", "member.untag", "member.move"] as const).flatMap((kind) => {
      const area = kind === "member.untag" ? {} : { area: "a" };
      return [
        [
          `${kind} without node or module`,
          { operations: [{ kind, ...area }] },
          "operations[0].node",
        ],
        [
          `${kind} with node and module`,
          { operations: [{ kind, node: "decl:a#A", module: "a", ...area }] },
          "operations[0].module",
        ],
        [
          `${kind} with a malformed node id`,
          { operations: [{ kind, node: "src/a.tsx#A", ...area }] },
          "operations[0].node",
        ],
        [
          `${kind} on a route`,
          { operations: [{ kind, node: "route:/customers", ...area }] },
          "operations[0].node",
        ],
        [
          `${kind} on a layout`,
          { operations: [{ kind, node: "route:/~layout", ...area }] },
          "operations[0].node",
        ],
        [`${kind} on app`, { operations: [{ kind, node: "app", ...area }] }, "operations[0].node"],
        [
          `${kind} on an area`,
          { operations: [{ kind, node: "area:a", ...area }] },
          "operations[0].node",
        ],
        [
          `${kind} on a relative module path`,
          { operations: [{ kind, module: "../a", ...area }] },
          "operations[0].module",
        ],
        [
          `${kind} on an empty module`,
          { operations: [{ kind, module: "", ...area }] },
          "operations[0].module",
        ],
        [
          `${kind} on a src/ module by its slash form`,
          { operations: [{ kind, module: "/src/a", ...area }] },
          "operations[0].module",
        ],
        [
          `${kind} with a slug field`,
          { operations: [{ kind, node: "decl:a#A", slug: "a", ...area }] },
          "operations[0].slug",
        ],
      ] as const;
    }),
    [
      "member.tag without an area",
      { operations: [{ kind: "member.tag", node: "decl:a#A" }] },
      "operations[0].area",
    ],
    [
      "member.tag with an invalid slug",
      { operations: [{ kind: "member.tag", node: "decl:a#A", area: "Customers" }] },
      "operations[0].area",
    ],
    [
      "member.tag with an area id",
      { operations: [{ kind: "member.tag", node: "decl:a#A", area: "area:a" }] },
      "operations[0].area",
    ],
    [
      "member.move without an area",
      { operations: [{ kind: "member.move", module: "a" }] },
      "operations[0].area",
    ],
    [
      "member.move with an invalid slug",
      { operations: [{ kind: "member.move", module: "a", area: "-a" }] },
      "operations[0].area",
    ],
    [
      "member.untag with an area",
      { operations: [{ kind: "member.untag", node: "decl:a#A", area: "a" }] },
      "operations[0].area",
    ],
    [
      "a later operation",
      {
        operations: [
          operations[0],
          operations[4],
          { kind: "member.tag", node: "decl:a#A", area: "A" },
        ],
      },
      "operations[2].area",
    ],
  ])(
    "%s refuses KST_SOURCE_REQUEST_INVALID request-shape naming the field",
    (_, request, field) => {
      const error = refusal(request);
      expect(error.code).toBe("KST_SOURCE_REQUEST_INVALID");
      expect(error.repair).toMatchObject({
        id: "fix-source-request",
        params: { component: "application_write", reason: "request-shape" },
      });
      expect(error.repair.params.field).toBe(field);
    },
  );

  const validator = new AjvJsonSchemaValidator();
  const closed = (properties: object, required: readonly string[]) => ({
    type: "object",
    properties,
    required,
    additionalProperties: false,
  });

  test("the request schema admits every operation shape and refuses the others", () => {
    const valid = (value: unknown) =>
      validator.getValidator({
        ...closed(APPLICATION_WRITE_REQUEST_PROPERTIES_V1, ["operations"]),
        $defs: APPLICATION_WRITE_REQUEST_DEFINITIONS_V1,
      } as never)(value).valid;
    expect(valid({ operations })).toBe(true);
    for (const operation of [
      { kind: "area.merge", area: "a" },
      { kind: "area.create", slug: "A" },
      { kind: "area.update", area: "a", slug: null },
      { kind: "member.tag", node: "decl:a#A", module: "a", area: "a" },
      { kind: "member.tag", node: "decl:a#A" },
      { kind: "member.untag", node: "decl:a#A", area: "a" },
      { kind: "member.move", module: "a#b", area: "a" },
      { kind: "member.tag", node: "decl:a#A", area: "a", extra: 1 },
    ]) {
      expect(valid({ operations: [operation] })).toBe(false);
    }
    expect(valid({ operations: [] })).toBe(false);
  });

  test("the result properties admit entries and post-write diagnostics only", () => {
    const valid = (value: unknown) =>
      validator.getValidator({
        ...closed(APPLICATION_WRITE_RESULT_PROPERTIES_V1, []),
        $defs: APPLICATION_WRITE_RESULT_DEFINITIONS_V1,
      } as never)(value).valid;
    const result: ApplicationWriteResultV1 = {
      entries: [
        { index: 0, outcome: "changed", created: ["area:customer"], area: "customer", rule: "tag" },
        { index: 1, outcome: "changed", renamed: [{ from: "area:clients", to: "area:customers" }] },
        { index: 2, outcome: "unchanged", area: "customers", rule: "module-default" },
        { index: 3, outcome: "unchanged" },
        { index: 4, outcome: "changed", collection: "deals" },
        {
          index: 5,
          outcome: "changed",
          instance: { id: "i:k1", root: "decl:routes/deals#DealsPage" },
          name: "DealsPage",
          declared: [{ slot: "rows", name: "DealRows", key: "c:rows" }],
          covered: true,
          area: "deals",
          rule: "tag",
        },
        {
          index: 6,
          outcome: "changed",
          covered: false,
          assembly: {
            id: "a:k2",
            parts: {
              list: {
                id: "i:k3",
                root: "decl:deals/list#DealList",
                name: "DealList",
                declared: [],
              },
              store: { state: "borrowed", collection: "deals" },
            },
          },
        },
        {
          index: 7,
          outcome: "changed",
          removal: {
            instances: ["i:k1"],
            declarations: [{ instance: "i:k1", path: "src/routes/deals.tsx", name: "DealsPage" }],
            routes: ["/deals"],
            collections: [],
            kept: [],
            deadLinks: [],
          },
        },
        { index: 8, outcome: "changed", dropped: { list: ["root/title"] } },
        // A recipe.expand reports each entry it wrote by recipe key.
        {
          index: 9,
          outcome: "changed",
          created: ["area:deals"],
          expanded: {
            crud: {
              outcome: "changed",
              area: "deals",
              rule: "assembly",
              assembly: {
                id: "a:k4",
                parts: {
                  list: {
                    id: "i:k5",
                    root: "decl:deals/list#DealList",
                    name: "DealList",
                    declared: [],
                  },
                },
              },
            },
            listed: { outcome: "changed" },
          },
        },
        // A jsx.move names the moved element's address at the saved revision.
        {
          index: 10,
          outcome: "changed",
          moved: {
            address: {
              rosterId: `b3:${"1".repeat(32)}`,
              ref: { container: { kind: "module", modulePath: "src/app.tsx" }, siteId: "s4" },
            },
          },
        },
      ],
      areaDiagnostics: [
        {
          code: "KST_AREA_INCONSISTENT",
          reason: "near-duplicate-slug",
          nodes: ["area:customer", "area:customers"],
          repair: {
            id: "apply-application-operation",
            params: { operation: "member.move", node: "decl:a#A", area: "customers" },
          },
        },
      ],
    };
    expect(valid(result)).toBe(true);
    // A refused write lists the entries its refusal belongs to; one a recipe wrote under its recipe entry, by key.
    expect(valid({ entries: [{ index: 2, outcome: "refused" }] })).toBe(true);
    expect(
      valid({
        entries: [{ index: 2, outcome: "refused", expanded: { tasks: { outcome: "refused" } } }],
      }),
    ).toBe(true);
    for (const value of [
      { entries: [] },
      { entries: [{ index: 0, outcome: "saved" }] },
      { entries: [{ index: 0, outcome: "changed", rule: "inferred" }] },
      { entries: [{ index: 0, outcome: "changed", area: "Customers" }] },
      { entries: [{ index: 0, outcome: "changed", renamed: [{ from: "area:a" }] }] },
      { entries: [{ outcome: "changed" }] },
      { entries: [{ index: -1, outcome: "changed" }] },
      { entries: [{ index: 0, outcome: "changed", instance: { id: "a:k1", root: "decl:a#A" } }] },
      { entries: [{ index: 0, outcome: "changed", assembly: { id: "a:k1" } }] },
      { entries: [{ index: 0, outcome: "changed", name: "" }] },
      { entries: [{ index: 0, outcome: "changed", declared: [{ slot: "a" }] }] },
      { entries: [{ index: 0, outcome: "changed", declared: [{ slot: "a", name: "A" }] }] },
      { entries: [{ index: 0, outcome: "changed", covered: "yes" }] },
      // A created part names its component and children; a borrowed part has only its state and collection.
      {
        entries: [
          {
            index: 0,
            outcome: "changed",
            assembly: { id: "a:k1", parts: { list: { id: "i:k2", root: "decl:a#A" } } },
          },
        ],
      },
      {
        entries: [
          {
            index: 0,
            outcome: "changed",
            assembly: {
              id: "a:k1",
              parts: { store: { state: "borrowed", collection: "deals", root: "decl:a#A" } },
            },
          },
        ],
      },
      { entries: [{ index: 0, outcome: "changed", removal: { instances: [] } }] },
      { entries: [{ index: 0, outcome: "changed", moved: { address: "s4" } }] },
      { areaDiagnostics: [] },
      { status: "saved" },
      {
        entries: [
          { index: 0, outcome: "changed", expanded: { crud: { index: 1, outcome: "changed" } } },
        ],
      },
      {
        entries: [
          {
            index: 0,
            outcome: "changed",
            expanded: { crud: { outcome: "changed", expanded: {} } },
          },
        ],
      },
    ]) {
      expect(valid(value)).toBe(false);
    }
  });
});

describe("application_write batch entries", () => {
  const refusal = (request: unknown) => {
    try {
      ownApplicationWriteRequestV1(request);
    } catch (error) {
      return error as { code: string; repair: { id: string; params: Record<string, unknown> } };
    }
    throw new Error("expected a refusal");
  };
  const fields = [
    { name: "title", type: "text", required: true, unique: true },
    { name: "customer", type: "relationship", collection: "customers" },
    { name: "notes", type: "join", collection: "notes", on: "deal", hasMany: false },
  ];
  const handle = `b3:${hex("7")}:src/routes/deals.tsx#Deals:s7`;
  test("an update fill's child may leave out its key: the host pairs it or refuses with the update to send", () => {
    expect(() =>
      ownApplicationWriteRequestV1({
        operations: [
          {
            kind: "instance.update",
            id: "i:k1",
            changes: {
              fills: {
                items: {
                  kind: "child-list",
                  items: [{ template: { library: "Card" }, fills: {} }],
                },
              },
            },
          },
        ],
      }),
    ).not.toThrow();
  });
  /** Every entry kind, each reference naming an earlier entry; entries 4–6, 8–9, 13 and 23 are fold-able forms. */
  const batch = [
    { kind: "area.create", slug: "deals" },
    { kind: "area.create", slug: "deal-notes", parent: { ref: 0 } },
    { kind: "collection.create", name: "deals", fields, area: "deals" },
    {
      kind: "instance.create",
      template: { library: "RecordList" },
      fills: { collection: { ref: 2 } },
      placement: { kind: "route", path: "src/routes/deals.tsx", routePath: "/deals" },
      area: { ref: 0 },
    },
    {
      kind: "instance.update",
      id: { ref: 3 },
      changes: {
        fills: {
          toolbarActions: {
            kind: "child-list",
            items: [
              {
                key: "c:a1",
                template: { library: "CreateRecordAction" },
                fills: { collection: { ref: 2 } },
              },
            ],
          },
        },
      },
    },
    {
      kind: "collection.field.add",
      collection: { ref: 2 },
      fields: [{ name: "owner", type: "relationship", collection: { ref: 2 } }],
    },
    { kind: "member.tag", node: { ref: 3 }, area: { ref: 0 } },
    {
      kind: "assembly.create",
      blueprint: "MasterDetail",
      params: { collection: "orders" },
      placements: {
        detail: { kind: "jsx", parent: { ref: 3 }, placement: { kind: "last" } },
        list: { kind: "existing-module", module: { ref: 3 }, placement: { kind: "start" } },
      },
      area: "deals",
    },
    { kind: "assembly.update", id: { ref: 7 }, changes: { params: { title: "Deals" } } },
    { kind: "member.move", node: { ref: 7, part: "list" }, area: "deals" },
    {
      kind: "instance.update",
      id: "i:k1",
      changes: { fills: { title: { kind: "literal", value: "Deals" } }, override: true },
    },
    {
      kind: "assembly.update",
      id: "a:k2",
      changes: {
        params: { title: "Orders" },
        placements: { chart: { kind: "new-module", path: "src/orders/chart.tsx" } },
        resolutions: { "list:root/title": "keep" },
      },
    },
    {
      kind: "collection.field.add",
      collection: "customers",
      fields: [{ name: "vip", type: "boolean" }],
    },
    { kind: "instance.remove", id: { ref: 3 } },
    { kind: "assembly.remove", id: "a:k2", collections: "remove" },
    { kind: "instance.remove", id: "i:k1" },
    { kind: "area.dissolve", area: "deal-notes" },
    { kind: "area.delete", area: "legacy", collections: "remove" },
    { kind: "area.update", area: "deals", parent: { ref: 1 } },
    {
      kind: "jsx.property.set",
      target: "an-element-address",
      name: "class",
      valueExpression: '"wide"',
      scope: "all",
    },
    {
      kind: "jsx.content.set",
      target: "an-element-address",
      content: { kind: "text", text: "Deals" },
      scope: "all",
    },
    {
      kind: "jsx.move",
      target: handle,
      parent: "a-parent-address",
      placement: { kind: "after", sibling: "a-sibling-address" },
    },
    { kind: "expression.replace", target: "a-value-address", source: "10" },
    { kind: "jsx.property.remove", target: handle, name: "title" },
    { kind: "jsx.remove", target: "an-element-address" },
    { kind: "member.untag", node: { ref: 3 } },
    {
      kind: "instance.update",
      id: "i:k3",
      changes: {
        append: {
          template: { library: "RecordDetail" },
          slot: "sections",
          children: [
            { template: { library: "RecordComments" }, fills: { collection: { ref: 2 } } },
          ],
        },
      },
    },
    {
      kind: "assembly.update",
      id: "a:k2",
      changes: {
        append: {
          template: { project: { path: "src/Detail.tsx", export: "Detail" } },
          slot: "actions",
          children: [{ key: "c:x1", template: { library: "RemoveRecordAction" }, fills: {} }],
        },
      },
    },
    {
      kind: "recipe.expand",
      recipe: "LinkedRecords",
      params: { area: "deals", fields: [{ name: "title", type: "text" }], target: "customers" },
    },
    { kind: "member.tag", node: { ref: 28, key: "crud", part: "list" }, area: "deals" },
  ];
  const validator = new AjvJsonSchemaValidator();
  const closed = (properties: object, required: readonly string[]) => ({
    type: "object",
    properties,
    required,
    additionalProperties: false,
  });

  test("every entry kind, its references and its fold-able forms own exactly, in order", () => {
    expect(ownApplicationWriteRequestV1({ operations: batch })).toEqual({ operations: batch });
    // A refactor entry is its request's only entry, so its kinds are owned in their own block below.
    expect(new Set(batch.map((entry) => entry.kind))).toEqual(
      new Set(
        APPLICATION_OPERATION_KINDS_V1.filter(
          (kind) => !(APPLICATION_REFACTOR_KINDS_V1 as readonly string[]).includes(kind),
        ),
      ),
    );
  });

  test.each<readonly [string, unknown, string]>([
    [
      "a repair on an instance update",
      {
        kind: "instance.update",
        id: "i:k1",
        changes: { repair: { kind: "upgrade", versions: "current" } },
      },
      "operations[1].changes.repair",
    ],
    [
      "a repair on an assembly update",
      { kind: "assembly.update", id: "a:k1", changes: { repair: { kind: "skip", part: "list" } } },
      "operations[1].changes.repair",
    ],
    [
      "part fills, a host input",
      { kind: "assembly.update", id: "a:k1", changes: { partFills: { list: { fills: {} } } } },
      "operations[1].changes.partFills",
    ],
    [
      "an instance update of an assembly id",
      { kind: "instance.update", id: "a:k1", changes: {} },
      "operations[1].id",
    ],
    [
      "an assembly removal of an instance id",
      { kind: "assembly.remove", id: "i:k1" },
      "operations[1].id",
    ],
    ["an update without changes", { kind: "instance.update", id: "i:k1" }, "operations[1].changes"],
    [
      "an unknown update change",
      { kind: "assembly.update", id: "a:k1", changes: { scope: "all" } },
      "operations[1].changes",
    ],
    [
      "an append without children",
      {
        kind: "instance.update",
        id: "i:k1",
        changes: { append: { template: { library: "Card" }, slot: "items", children: [] } },
      },
      "operations[1].changes",
    ],
    [
      "an append without its slot",
      {
        kind: "instance.update",
        id: "i:k1",
        changes: {
          append: {
            template: { library: "Card" },
            children: [{ template: { library: "Card" }, fills: {} }],
          },
        },
      },
      "operations[1].changes",
    ],
    [
      "an append child with a malformed key",
      {
        kind: "assembly.update",
        id: "a:k1",
        changes: {
          append: {
            template: { library: "Card" },
            slot: "items",
            children: [{ key: "one", template: { library: "Card" }, fills: {} }],
          },
        },
      },
      "operations[1].changes",
    ],
    [
      "a removal keeping collections by name",
      { kind: "instance.remove", id: "i:k1", collections: "keep" },
      "operations[1].collections",
    ],
    [
      "an instance create of a blueprint",
      {
        kind: "instance.create",
        template: { blueprint: "MasterDetail" },
        fills: {},
        placement: { kind: "new-module", path: "src/a.tsx" },
      },
      "operations[1].template",
    ],
    [
      "an instance create without a placement",
      { kind: "instance.create", template: { library: "Card" }, fills: {} },
      "operations[1].placement",
    ],
    [
      "a fill map given as one fill",
      {
        kind: "instance.create",
        template: { library: "Card" },
        fills: { kind: "literal", value: 1 },
        placement: { kind: "new-module", path: "src/a.tsx" },
      },
      "operations[1].fills",
    ],
    [
      "an unknown placement kind",
      {
        kind: "instance.create",
        template: { library: "Card" },
        fills: {},
        placement: { kind: "page" },
      },
      "operations[1].placement",
    ],
    [
      "an assembly create without params",
      { kind: "assembly.create", blueprint: "MasterDetail" },
      "operations[1].params",
    ],
    [
      "a collection create without fields",
      { kind: "collection.create", name: "deals" },
      "operations[1].fields",
    ],
    [
      "a collection create with no field",
      { kind: "collection.create", name: "deals", fields: [] },
      "operations[1].fields",
    ],
    [
      "a field nesting its descriptor under field",
      {
        kind: "collection.create",
        name: "deals",
        fields: [{ name: "title", field: { type: "text" } }],
      },
      "operations[1].fields[0]",
    ],
    [
      "a field without a name",
      { kind: "collection.field.add", collection: "deals", fields: [{ type: "text" }] },
      "operations[1].fields[0]",
    ],
    [
      "a field descriptor naming its collection by an object",
      {
        kind: "collection.create",
        name: "deals",
        fields: [{ name: "owner", type: "relationship", collection: { name: "users" } }],
      },
      "operations[1].fields[0].collection",
    ],
    [
      "a collection create naming a field twice",
      { kind: "collection.create", name: "deals", fields: [...fields, ...fields] },
      `operations[1].fields[${fields.length}].name`,
    ],
    [
      "a field add naming a field twice",
      { kind: "collection.field.add", collection: "deals", fields: [...fields, ...fields] },
      `operations[1].fields[${fields.length}].name`,
    ],
    [
      "a collection create outside the project",
      { kind: "collection.create", name: "deals", fields, path: "karst-programs/a/db.ts" },
      "operations[1].path",
    ],
    [
      "a field add without a collection",
      { kind: "collection.field.add", collection: "", fields },
      "operations[1].collection",
    ],
    [
      "a field add naming its collection by null",
      { kind: "collection.field.add", collection: null, fields },
      "operations[1].collection",
    ],
    [
      "a field add naming its collection by a list",
      { kind: "collection.field.add", collection: [1], fields },
      "operations[1].collection",
    ],
    [
      "a field add naming its collection by an object",
      { kind: "collection.field.add", collection: { name: "x" }, fields },
      "operations[1].collection",
    ],
    [
      "an assembly create with a malformed params",
      { kind: "assembly.create", blueprint: "MasterDetail", params: "x" },
      "operations[1].params",
    ],
    [
      "an assembly create with a malformed placement",
      {
        kind: "assembly.create",
        blueprint: "MasterDetail",
        params: {},
        placements: { list: { kind: "module" } },
      },
      "operations[1].placements",
    ],
    [
      "an assembly create with an empty blueprint",
      { kind: "assembly.create", blueprint: "", params: {} },
      "operations[1].blueprint",
    ],
    [
      "an instance create with an empty name",
      {
        kind: "instance.create",
        template: { library: "Card" },
        fills: {},
        placement: { kind: "new-module", path: "src/a.tsx" },
        name: "",
      },
      "operations[1].name",
    ],
    [
      "a dissolve of an area id",
      { kind: "area.dissolve", area: "area:deals" },
      "operations[1].area",
    ],
    [
      "a delete with a node",
      { kind: "area.delete", area: "deals", node: "decl:a#A" },
      "operations[1].node",
    ],
    [
      "a reference with an extra field",
      { kind: "member.tag", node: { ref: 0, id: "i:k1" }, area: "a" },
      "operations[1].node",
    ],
    ["a negative reference", { kind: "instance.remove", id: { ref: -1 } }, "operations[1].id"],
    [
      "a fractional reference",
      { kind: "instance.update", id: { ref: 0.5 }, changes: {} },
      "operations[1].id",
    ],
    [
      "a reference with an empty part",
      { kind: "member.move", node: { ref: 0, part: "" }, area: "a" },
      "operations[1].node",
    ],
    [
      "a recipe expansion without params",
      { kind: "recipe.expand", recipe: "Tasks" },
      "operations[1].params",
    ],
    [
      "a recipe expansion with an empty recipe",
      { kind: "recipe.expand", recipe: "", params: {} },
      "operations[1].recipe",
    ],
    [
      "a recipe expansion with params as a list",
      { kind: "recipe.expand", recipe: "Tasks", params: [] },
      "operations[1].params",
    ],
    [
      "a reference with an empty key",
      { kind: "member.move", node: { ref: 0, key: "" }, area: "a" },
      "operations[1].node",
    ],
    [
      "an NF operation target that is no address string",
      { kind: "jsx.remove", target: 7 },
      "operations[1].target",
    ],
    [
      "an NF operation target that is an NF node handle",
      {
        kind: "jsx.remove",
        target: { kind: "node", path: "src/a.tsx", id: "n1", occurrence: [0] },
      },
      "operations[1].target",
    ],
    [
      "an NF operation without its target",
      { kind: "jsx.property.remove", name: "x" },
      "operations[1].target",
    ],
    [
      "an NF operation with a scope other than all",
      { kind: "jsx.remove", target: "a", scope: "one" },
      "operations[1].scope",
    ],
    [
      "a text set without text content",
      { kind: "jsx.content.set", target: "a", content: { kind: "html", text: "x" } },
      "operations[1].content",
    ],
    [
      "a move without a placement kind",
      { kind: "jsx.move", target: "a", parent: "b", placement: { sibling: "c" } },
      "operations[1]",
    ],
    [
      "a property value holding a control character",
      { kind: "jsx.property.set", target: "a", name: "pattern", valueExpression: '"^\u0000d$"' },
      "operations[1].valueExpression",
    ],
    [
      "text content holding a control character",
      { kind: "jsx.content.set", target: "a", content: { kind: "text", text: "a\u0007" } },
      "operations[1].content.text",
    ],
    [
      "an expression holding a control character",
      { kind: "expression.replace", target: "a", source: "/\u0000d/" },
      "operations[1].source",
    ],
  ])(
    "%s refuses KST_SOURCE_REQUEST_INVALID request-shape naming the field and the entry",
    (_, entry, field) => {
      const error = refusal({ operations: [{ kind: "area.create", slug: "a" }, entry] });
      expect(error.code).toBe("KST_SOURCE_REQUEST_INVALID");
      expect(error.repair).toEqual({
        id: "fix-source-request",
        params: expect.objectContaining({
          component: "application_write",
          reason: "request-shape",
          field,
          index: 1,
        }),
      });
    },
  );

  test("a node edit's written text names its control character, and keeps tab, LF and CR", () => {
    const error = refusal({
      operations: [{ kind: "expression.replace", target: "a", source: "/^\n\u0000d/" }],
    }) as unknown as { message: string };
    expect(error.message).toContain(
      "expression.replace source holds U+0000 at line:column 2:1; only tab, line feed and carriage return are allowed. A backslash is \\\\ in JSON.",
    );
    expect(
      ownApplicationWriteRequestV1({
        operations: [{ kind: "expression.replace", target: "a", source: "[\t1,\r\n2]" }],
      }),
    ).toMatchObject({ operations: [{ source: "[\t1,\r\n2]" }] });
  });

  test("an nf-edit entry is a host input: owned with the host option, an unknown kind without it", () => {
    const edit = {
      kind: "nf-edit",
      nfEdit: {
        operations: [
          {
            kind: "jsx.remove",
            target: { kind: "node", path: "src/a.tsx", id: "n1", occurrence: [0] },
          },
        ],
      },
    };
    expect(ownApplicationWriteRequestV1({ operations: [edit] }, { host: true })).toEqual({
      operations: [edit],
    });
    expect(refusal({ operations: [edit] }).repair.params).toMatchObject({
      field: "operations[0].kind",
      index: 0,
    });
    // A host nf-edit names node handles; an address is the product agent's, in a flat operation.
    expect(() =>
      ownApplicationWriteRequestV1(
        {
          operations: [
            {
              kind: "nf-edit",
              nfEdit: { operations: [{ kind: "jsx.remove", target: "an-address" }] },
            },
          ],
        },
        { host: true },
      ),
    ).toThrow(expect.objectContaining({ code: "KST_SOURCE_REQUEST_INVALID" }));
  });

  test("part fills on an update are a host input: owned with the host option, refused without it", () => {
    const update = {
      kind: "assembly.update",
      id: "a:k1",
      changes: {
        partFills: {
          list: { fills: { title: { kind: "literal", value: "x" } }, override: true },
          chart: { at: { "root/title": { kind: "literal", value: "y" } } },
        },
      },
    };
    expect(ownApplicationWriteRequestV1({ operations: [update] }, { host: true })).toEqual({
      operations: [update],
    });
    expect(refusal({ operations: [update] }).repair.params).toMatchObject({
      field: "operations[0].changes.partFills",
    });
    // So are the parts an assembly update plans again: a list of part keys.
    const replan = { kind: "assembly.update", id: "a:k1", changes: { replan: ["list"] } };
    expect(ownApplicationWriteRequestV1({ operations: [replan] }, { host: true })).toEqual({
      operations: [replan],
    });
    expect((refusal({ operations: [replan] }) as unknown as Error).message).toMatch(
      /append, not replan$/u,
    );
    expect(() =>
      ownApplicationWriteRequestV1(
        { operations: [{ ...replan, changes: { replan: "list" } }] },
        { host: true },
      ),
    ).toThrow(expect.objectContaining({ code: "KST_SOURCE_REQUEST_INVALID" }));
    // So is an instance update that leaves an instance whose hand edits it cannot keep: "skip" only.
    const skip = {
      kind: "instance.update",
      id: "i:k1",
      changes: { fills: { title: { kind: "literal", value: "x" } }, conflicts: "skip" },
    };
    expect(ownApplicationWriteRequestV1({ operations: [skip] }, { host: true })).toEqual({
      operations: [skip],
    });
    expect((refusal({ operations: [skip] }) as unknown as Error).message).toMatch(
      /append, not conflicts$/u,
    );
    expect(() =>
      ownApplicationWriteRequestV1(
        { operations: [{ ...skip, changes: { conflicts: "keep" } }] },
        { host: true },
      ),
    ).toThrow(expect.objectContaining({ code: "KST_SOURCE_REQUEST_INVALID" }));
    // The option admits nothing else: part fills still refuse in their own form, and a repair still refuses.
    expect(() =>
      ownApplicationWriteRequestV1(
        {
          operations: [
            {
              kind: "assembly.update",
              id: "a:k1",
              changes: { partFills: { list: { fills: {}, at: {} } } },
            },
          ],
        },
        { host: true },
      ),
    ).toThrow(expect.objectContaining({ code: "KST_SOURCE_REQUEST_INVALID" }));
    expect(() =>
      ownApplicationWriteRequestV1(
        {
          operations: [
            {
              kind: "assembly.update",
              id: "a:k1",
              changes: { repair: { kind: "skip", part: "list" } },
            },
          ],
        },
        { host: true },
      ),
    ).toThrow(expect.objectContaining({ code: "KST_SOURCE_REQUEST_INVALID" }));
  });

  describe("a repair and a detach are alone or refused", () => {
    const REPAIR = {
      kind: "instance.update",
      id: "i:k1",
      changes: { repair: { kind: "upgrade", versions: "current" } },
    };
    const REBIND = {
      kind: "instance.update",
      id: "i:k1",
      changes: { repair: { kind: "rebind", item: "project:src/Card.tsx#Card" } },
    };
    const SKIP = {
      kind: "assembly.update",
      id: "a:k1",
      changes: { repair: { kind: "skip", part: "list" } },
    };
    const DETACH = { kind: "instance.detach", id: "i:k1" };
    const PART = { kind: "assembly.detach", id: "a:k1", part: "list" };
    const OTHER = { kind: "area.create", slug: "billing" };

    test.each([DETACH, PART])(
      "alone from a caller other than the tool, %j says it runs only from the tool",
      (entry) => {
        expect(() => ownApplicationWriteRequestV1({ operations: [entry] })).toThrow(
          expect.objectContaining({
            message: `operations[0], an ${entry.kind} alone, runs only from the application_write tool`,
          }),
        );
      },
    );

    test("a lone app.update from a caller other than the tool says a host sends it beside other operations", () => {
      expect(() =>
        ownApplicationWriteRequestV1(
          { operations: [{ kind: "app.update", name: "Shop" }] },
          { host: true },
        ),
      ).toThrow(
        expect.objectContaining({
          message:
            "operations[0], an app.update alone, runs only from the application_write tool; a host sends it beside other operations",
        }),
      );
    });

    test.each([REPAIR, REBIND, SKIP, DETACH, PART, { kind: "assembly.detach", id: "a:k1" }])(
      "the tool's owner takes %j alone, and no other caller takes it",
      (entry) => {
        const request = { operations: [entry] };
        expect(ownApplicationWriteRequestV1(request, { routable: true })).toEqual(request);
        expect(ownApplicationWriteRequestV1(request, { host: true, routable: true })).toEqual(
          request,
        );
        expect(() => ownApplicationWriteRequestV1(request)).toThrow(
          expect.objectContaining({ code: "KST_SOURCE_REQUEST_INVALID" }),
        );
        expect(() => ownApplicationWriteRequestV1(request, { host: true })).toThrow(
          expect.objectContaining({ code: "KST_SOURCE_REQUEST_INVALID" }),
        );
      },
    );

    test.each([DETACH, PART])(
      "beside another entry, %j refuses naming the request that sends it alone",
      (entry) => {
        expect(() =>
          ownApplicationWriteRequestV1({ operations: [entry, OTHER] }, { routable: true }),
        ).toThrow(
          expect.objectContaining({
            message: `operations[0], an ${entry.kind}, must be its request's only operation. Send {"operations":[${JSON.stringify(entry)}]}, and the other operations in another application_write.`,
          }),
        );
      },
    );

    test.each([REPAIR, DETACH, PART])(
      "beside another entry, %j refuses with its index",
      (entry) => {
        expect(() =>
          ownApplicationWriteRequestV1({ operations: [OTHER, entry] }, { routable: true }),
        ).toThrow(
          expect.objectContaining({
            code: "KST_SOURCE_REQUEST_INVALID",
            repair: expect.objectContaining({
              params: expect.objectContaining({ component: "application_write", index: 1 }),
            }),
          }),
        );
      },
    );

    test("a detach refuses a mistyped id, an unknown field, an empty part and a reference", () => {
      for (const entry of [
        { kind: "instance.detach", id: "a:k1" },
        { kind: "assembly.detach", id: "i:k1" },
        { kind: "instance.detach", id: "i:k1", part: "list" },
        { kind: "instance.detach" },
        { kind: "assembly.detach", id: "a:k1", part: "" },
      ])
        expect(() =>
          ownApplicationWriteRequestV1({ operations: [entry] }, { routable: true }),
        ).toThrow(expect.objectContaining({ code: "KST_SOURCE_REQUEST_INVALID" }));
      expect(() =>
        ownApplicationWriteRequestV1(
          { operations: [{ kind: "instance.detach", id: { ref: 0 } }] },
          { routable: true },
        ),
      ).toThrow(expect.objectContaining({ code: "KST_APPLICATION_REFERENCE_UNRESOLVED" }));
    });

    test("a malformed repair refuses as the catalog update's owner refuses it", () => {
      expect(() =>
        ownApplicationWriteRequestV1(
          { operations: [{ ...REPAIR, changes: { repair: { kind: "upgrade" } } }] },
          { routable: true },
        ),
      ).toThrow(
        expect.objectContaining({
          code: "KST_SOURCE_REQUEST_INVALID",
          message: "upgrade repair has missing or extra fields",
        }),
      );
    });
  });

  test("an unknown update change lists what a batch update takes, part fills, replans and conflicts only for a host", () => {
    const entry = { kind: "assembly.update", id: "a:k1", changes: { scope: "all" } };
    expect((refusal({ operations: [entry] }) as unknown as Error).message).toBe(
      "A catalog update's changes are fills, override, params, placements, resolutions, append, not scope",
    );
    expect(() => ownApplicationWriteRequestV1({ operations: [entry] }, { host: true })).toThrow(
      /append, partFills, replan, conflicts, not scope/u,
    );
  });

  test("an append with both children and items, or neither, says it takes exactly one", () => {
    const sent = (form: Record<string, unknown>) => () =>
      ownApplicationWriteRequestV1({
        operations: [
          {
            kind: "instance.update",
            id: "i:k1",
            changes: { append: { template: { library: "RecordDetail" }, slot: "x", ...form } },
          },
        ],
      });
    const children = [{ template: { library: "Card" }, fills: {} }];
    const said = /append takes exactly one of children or items/u;
    expect(sent({ children, items: [{}] })).toThrow(said);
    expect(sent({})).toThrow(said);
    expect(sent({ items: [{}] })).not.toThrow();
    expect(sent({ children })).not.toThrow();
  });

  test("an append to what an earlier entry creates refuses KST_APPLICATION_REFERENCE_UNRESOLVED fold: no create takes an append", () => {
    const append = {
      template: { library: "RecordDetail" },
      slot: "actions",
      children: [{ template: { library: "RemoveRecordAction" }, fills: {} }],
    };
    const created = [
      { kind: "assembly.create", blueprint: "CRUD", params: { collection: "deals" } },
      {
        kind: "instance.create",
        template: { library: "RecordDetail" },
        fills: {},
        placement: { kind: "new-module", path: "src/a.tsx" },
      },
    ];
    expect(
      refusal({
        operations: [...created, { kind: "instance.update", id: { ref: 1 }, changes: { append } }],
      }).repair,
    ).toEqual({
      id: "fix-application-reference",
      params: { reason: "fold", index: 2, field: "operations[2].id", ref: 1 },
    });
    expect(
      refusal({
        operations: [
          ...created,
          { kind: "instance.update", id: { ref: 0, part: "record" }, changes: { append } },
        ],
      }).repair,
    ).toEqual({
      id: "fix-application-reference",
      params: { reason: "fold", index: 2, field: "operations[2].id", ref: 0, part: "record" },
    });
    expect(
      refusal({
        operations: [...created, { kind: "assembly.update", id: { ref: 0 }, changes: { append } }],
      }),
    ).toMatchObject({
      code: "KST_APPLICATION_REFERENCE_UNRESOLVED",
      repair: { params: { reason: "fold", field: "operations[2].id" } },
    });
    // The same append of an existing object owns.
    expect(
      ownApplicationWriteRequestV1({
        operations: [...created, { kind: "instance.update", id: "i:k1", changes: { append } }],
      }).operations,
    ).toHaveLength(3);
    // A host's append alone to an assembly part an earlier entry creates owns: a CRUD create's related list (the planner places it in that create).
    const part = { kind: "instance.update", id: { ref: 0, part: "record" }, changes: { append } };
    expect(
      ownApplicationWriteRequestV1({ operations: [...created, part] }, { host: true })
        .operations[2],
    ).toEqual(part);
    for (const other of [
      { kind: "instance.update", id: { ref: 1 }, changes: { append } },
      {
        kind: "instance.update",
        id: { ref: 0, part: "record" },
        changes: { append, fills: { title: { kind: "literal", value: "x" } } },
      },
    ])
      expect(() =>
        ownApplicationWriteRequestV1({ operations: [...created, other] }, { host: true }),
      ).toThrow(/no create takes an append|takes no other change/u);
  });

  test("a reference to a recipe.expand entry names a recipe key, and only such a reference does: KST_APPLICATION_REFERENCE_UNRESOLVED key", () => {
    const recipe = { kind: "recipe.expand", recipe: "TaskArea", params: {} };
    const tag = (node: object) => ({ kind: "member.tag", node, area: "tasks" });
    expect(
      ownApplicationWriteRequestV1({ operations: [recipe, tag({ ref: 0, key: "tasks" })] })
        .operations[1],
    ).toEqual(tag({ ref: 0, key: "tasks" }));
    expect(refusal({ operations: [recipe, tag({ ref: 0 })] }).repair).toEqual({
      id: "fix-application-reference",
      params: { reason: "key", index: 1, field: "operations[1].node", ref: 0 },
    });
    expect(
      refusal({
        operations: [
          { kind: "area.create", slug: "a" },
          { kind: "area.update", area: "a", parent: { ref: 0, key: "tasks" } },
        ],
      }).repair,
    ).toEqual({
      id: "fix-application-reference",
      params: { reason: "key", index: 1, field: "operations[1].parent", ref: 0, key: "tasks" },
    });
    // A forward reference with a key refuses forward first; a key on a fill reference counts alike.
    expect(
      refusal({ operations: [tag({ ref: 1, key: "tasks" }), recipe] }).repair.params,
    ).toMatchObject({ reason: "forward", key: "tasks" });
    expect(
      refusal({
        operations: [
          recipe,
          {
            kind: "instance.create",
            template: { library: "RecordList" },
            fills: { collection: { ref: 0 } },
            placement: { kind: "new-module", path: "src/a.tsx" },
          },
        ],
      }).repair.params,
    ).toMatchObject({ reason: "key", field: "operations[1].fills.collection" });
    // An append to what a recipe entry creates is a fold, as for any create.
    expect(
      refusal({
        operations: [
          recipe,
          {
            kind: "instance.update",
            id: { ref: 0, key: "record" },
            changes: {
              append: {
                template: { library: "RecordDetail" },
                slot: "sections",
                children: [{ template: { library: "RecordComments" }, fills: {} }],
              },
            },
          },
        ],
      }).repair.params,
    ).toEqual({ reason: "fold", index: 1, field: "operations[1].id", ref: 0, key: "record" });
  });

  test("an NF operation outside the roster is an unknown kind", () => {
    expect(refusal({ operations: [{ kind: "jsx.insert", target: "a" }] }).repair).toMatchObject({
      id: "fix-source-request",
      params: { component: "application_write", field: "operations[0].kind", index: 0 },
    });
  });

  test.each<readonly [string, unknown, string, number]>([
    ["names its own entry", { kind: "instance.remove", id: { ref: 1 } }, "operations[1].id", 1],
    [
      "names a later entry",
      { kind: "member.tag", node: { ref: 4, part: "list" }, area: "a" },
      "operations[1].node",
      4,
    ],
    [
      "is a later collection fill",
      {
        kind: "instance.create",
        template: { library: "RecordList" },
        fills: { collection: { ref: 2 } },
        placement: { kind: "new-module", path: "src/a.tsx" },
      },
      "operations[1].fills.collection",
      2,
    ],
    [
      "is a later child's fill",
      {
        kind: "instance.update",
        id: "i:k1",
        changes: {
          fills: {
            items: {
              kind: "child-list",
              items: [
                { key: "c:a1", template: { library: "Card" }, fills: { collection: { ref: 3 } } },
              ],
            },
          },
        },
      },
      "operations[1].changes.fills.items.items[0].fills.collection",
      3,
    ],
    [
      "is a later JSX parent",
      {
        kind: "instance.create",
        template: { library: "Card" },
        fills: {},
        placement: { kind: "jsx", parent: { ref: 1 }, placement: { kind: "first" } },
      },
      "operations[1].placement.parent",
      1,
    ],
    [
      "is a later module",
      {
        kind: "assembly.create",
        blueprint: "MasterDetail",
        params: {},
        placements: {
          list: { kind: "existing-module", module: { ref: 5 }, placement: { kind: "start" } },
        },
      },
      "operations[1].placements.list.module",
      5,
    ],
    [
      "is a later relationship target",
      {
        kind: "collection.create",
        name: "deals",
        fields: [{ name: "owner", type: "relationship", collection: { ref: 2 } }],
      },
      "operations[1].fields[0].collection",
      2,
    ],
    [
      "is a later area",
      { kind: "collection.create", name: "deals", fields, area: { ref: 1 } },
      "operations[1].area",
      1,
    ],
    [
      "is a later parent",
      { kind: "area.update", area: "a", parent: { ref: 1 } },
      "operations[1].parent",
      1,
    ],
    [
      "is a later collection of a field add",
      { kind: "collection.field.add", collection: { ref: 1 }, fields },
      "operations[1].collection",
      1,
    ],
    [
      "is a later parent of an area create",
      { kind: "area.create", slug: "b", parent: { ref: 2 } },
      "operations[1].parent",
      2,
    ],
    [
      "is a later area of a member",
      { kind: "member.tag", node: "decl:a#A", area: { ref: 1 } },
      "operations[1].area",
      1,
    ],
    [
      "is a later module in an assembly update's placements",
      {
        kind: "assembly.update",
        id: "a:k1",
        changes: {
          placements: {
            list: { kind: "existing-module", module: { ref: 3 }, placement: { kind: "start" } },
          },
        },
      },
      "operations[1].changes.placements.list.module",
      3,
    ],
  ])(
    "a reference that %s refuses KST_APPLICATION_REFERENCE_UNRESOLVED forward",
    (_, entry, field, ref) => {
      const error = refusal({ operations: [{ kind: "area.create", slug: "a" }, entry] });
      expect(error.code).toBe("KST_APPLICATION_REFERENCE_UNRESOLVED");
      expect(error.repair).toEqual({
        id: "fix-application-reference",
        params: {
          reason: "forward",
          index: 1,
          field,
          ref,
          ...((entry as { node?: { part?: string } }).node?.part === undefined
            ? {}
            : { part: "list" }),
        },
      });
    },
  );

  test("the request schema admits every entry kind and its references, and refuses malformed references", () => {
    const check = validator.getValidator({
      ...closed(APPLICATION_WRITE_REQUEST_PROPERTIES_V1, ["operations"]),
      $defs: APPLICATION_WRITE_REQUEST_DEFINITIONS_V1,
    } as never);
    const valid = (value: unknown) => check(value).valid;
    for (const entry of batch)
      expect([entry.kind, valid({ operations: [entry] })]).toEqual([entry.kind, true]);
    // The owner, not the schema, keeps a repair and a detach to a request of their one entry.
    for (const entry of [
      {
        kind: "instance.update",
        id: "i:k1",
        changes: { repair: { kind: "upgrade", versions: "current" } },
      },
      { kind: "assembly.update", id: "a:k1", changes: { repair: { kind: "skip", part: "list" } } },
      { kind: "instance.detach", id: "i:k1" },
      { kind: "assembly.detach", id: "a:k1" },
      { kind: "assembly.detach", id: "a:k1", part: "list" },
    ])
      expect([entry, valid({ operations: [entry] })]).toEqual([entry, true]);
    for (const entry of [
      { kind: "instance.update", id: "i:k1", changes: { repair: { kind: "rebind" } } },
      { kind: "instance.detach", id: "a:k1" },
      { kind: "instance.detach", id: "i:k1", part: "list" },
      { kind: "assembly.detach", id: "a:k1", part: "" },
      { kind: "instance.update", id: "a:k1", changes: {} },
      { kind: "assembly.update", id: "a:k1", changes: { partFills: { list: { fills: {} } } } },
      { kind: "instance.remove", id: { ref: -1 } },
      { kind: "member.tag", node: { ref: 0, id: "x" }, area: "a" },
      { kind: "area.dissolve", area: "deals", collections: "remove" },
      { kind: "collection.create", name: "deals", fields: [] },
      { kind: "jsx.remove", target: 7 },
      { kind: "jsx.remove", target: "a", scope: "one" },
      { kind: "nf-edit", nfEdit: { operations: [{ kind: "jsx.remove", target: "a" }] } },
      {
        kind: "instance.create",
        template: { library: "Card" },
        fills: { title: { ref: "0" } },
        placement: { kind: "new-module", path: "src/a.tsx" },
      },
      {
        kind: "instance.update",
        id: "i:k1",
        changes: { append: { template: { library: "Card" }, slot: "items", children: [] } },
      },
      {
        kind: "instance.update",
        id: "i:k1",
        changes: {
          append: {
            template: { library: "Card" },
            children: [{ template: { library: "Card" }, fills: {} }],
          },
        },
      },
      { kind: "recipe.expand", recipe: "TaskArea" },
      { kind: "recipe.expand", recipe: "TaskArea", params: {}, area: "tasks" },
      { kind: "member.tag", node: { ref: 0, key: "" }, area: "a" },
    ])
      expect([entry, valid({ operations: [entry] })]).toEqual([entry, false]);
  });
});

describe("application_write refactor entries", () => {
  const refusal = (request: unknown, options?: { host: true }) => {
    try {
      ownApplicationWriteRequestV1(request, options);
    } catch (error) {
      return error as { code: string; repair: { id: string; params: Record<string, unknown> } };
    }
    throw new Error("expected a refusal");
  };
  const local = "b3:0123456789abcdef0123456789abcdef:src/panel.tsx#Panel:s4";
  const entries = [
    { kind: "rename", target: "decl:customers#Customers", name: "Clients" },
    { kind: "rename", target: "collection:notes", name: "Memos", binding: "Notes" },
    { kind: "rename", target: local, name: "total", binding: "count" },
    { kind: "rename", target: "decl:billing/invoice#total", name: "amount", parameter: "rate" },
    {
      kind: "parameter.add",
      target: "decl:billing/invoice#total",
      name: "rate",
      type: "number",
      value: "1",
      optional: true,
      placement: { kind: "after", parameter: "base" },
    },
    {
      kind: "parameter.add",
      target: "decl:billing/invoice#total",
      name: "rate",
      type: "number",
      placement: { kind: "first" },
    },
    { kind: "parameter.remove", target: "decl:billing/invoice#total", name: "rate" },
    {
      kind: "component.extract",
      target: local,
      name: "Header",
      destination: { kind: "new-module", path: "src/header.tsx" },
      types: { count: "number" },
    },
    {
      kind: "component.extract",
      target: local,
      name: "Header",
      destination: {
        kind: "existing-module",
        module: { kind: "module", path: "src/panel.tsx" },
        placement: {
          kind: "before",
          target: { kind: "component", path: "src/panel.tsx", name: "Panel" },
        },
      },
    },
  ];
  const check = new AjvJsonSchemaValidator().getValidator({
    type: "object",
    properties: APPLICATION_WRITE_REQUEST_PROPERTIES_V1,
    required: ["operations"],
    additionalProperties: false,
    $defs: APPLICATION_WRITE_REQUEST_DEFINITIONS_V1,
  } as never);

  test("each refactor entry owns exactly, alone in its request, and its schema admits it", () => {
    expect(new Set(entries.map((entry) => entry.kind))).toEqual(
      new Set(APPLICATION_REFACTOR_KINDS_V1),
    );
    for (const entry of entries) {
      expect(ownApplicationWriteRequestV1({ operations: [entry] })).toEqual({
        operations: [entry],
      });
      expect([entry, check({ operations: [entry] }).valid]).toEqual([entry, true]);
    }
  });

  test("a refactor entry beside any other entry refuses KST_SOURCE_REQUEST_INVALID request-shape at its kind", () => {
    expect(
      refusal({ operations: [{ kind: "area.create", slug: "a" }, entries[0]] }).repair,
    ).toEqual({
      id: "fix-source-request",
      params: {
        component: "application_write",
        reason: "request-shape",
        field: "operations[1].kind",
        expected: "a request of this one operation",
        index: 1,
      },
    });
    expect(refusal({ operations: [entries[0], entries[6]] }).repair.params).toMatchObject({
      field: "operations[0].kind",
      index: 0,
    });
  });

  test.each<readonly [string, unknown, string]>([
    ["a rename without a name", { kind: "rename", target: "decl:a#A" }, "operations[0].name"],
    [
      "a name that is not an identifier",
      { kind: "rename", target: "decl:a#A", name: "a-b" },
      "operations[0].name",
    ],
    [
      "a rename with an unknown field",
      { kind: "rename", target: "decl:a#A", name: "B", scope: "all" },
      "operations[0].scope",
    ],
    [
      "a binding that is not an identifier",
      { kind: "rename", target: "decl:a#A", name: "B", binding: "" },
      "operations[0].binding",
    ],
    [
      "a target that is a route",
      { kind: "rename", target: "route:/deals", name: "B" },
      "operations[0].target",
    ],
    [
      "a target that is not a string",
      { kind: "parameter.remove", target: { kind: "node" }, name: "x" },
      "operations[0].target",
    ],
    [
      "a parameter add without a type",
      { kind: "parameter.add", target: "decl:a#f", name: "x" },
      "operations[0].type",
    ],
    [
      "an empty value",
      { kind: "parameter.add", target: "decl:a#f", name: "x", type: "number", value: "" },
      "operations[0].value",
    ],
    [
      "an optional that is no boolean",
      { kind: "parameter.add", target: "decl:a#f", name: "x", type: "number", optional: "yes" },
      "operations[0].optional",
    ],
    [
      "a value holding a control character",
      { kind: "parameter.add", target: "decl:a#f", name: "x", type: "string", value: '"\u0000"' },
      "operations[0].value",
    ],
    [
      "a placement beside nothing",
      {
        kind: "parameter.add",
        target: "decl:a#f",
        name: "x",
        type: "number",
        placement: { kind: "after" },
      },
      "operations[0].placement",
    ],
    [
      "a placement by sibling",
      {
        kind: "parameter.add",
        target: "decl:a#f",
        name: "x",
        type: "number",
        placement: { kind: "before", sibling: "y" },
      },
      "operations[0].placement",
    ],
    [
      "an extract of a node id",
      {
        kind: "component.extract",
        target: "decl:a#A",
        name: "B",
        destination: { kind: "new-module", path: "src/b.tsx" },
      },
      "operations[0].target",
    ],
    [
      "an extract without a destination",
      { kind: "component.extract", target: local, name: "B" },
      "operations[0].destination",
    ],
    [
      "an extract into a route",
      {
        kind: "component.extract",
        target: local,
        name: "B",
        destination: { kind: "route", path: "src/b.tsx" },
      },
      "operations[0].destination",
    ],
    [
      "an extract into a program module",
      {
        kind: "component.extract",
        target: local,
        name: "B",
        destination: { kind: "new-module", path: "karst-programs/p/b.tsx" },
      },
      "operations[0].destination.path",
    ],
    [
      "an extract placed by address",
      {
        kind: "component.extract",
        target: local,
        name: "B",
        destination: {
          kind: "existing-module",
          module: { kind: "module", path: "src/a.tsx" },
          placement: { kind: "after", target: local },
        },
      },
      "operations[0].destination.placement",
    ],
    [
      "a type that is no text",
      {
        kind: "component.extract",
        target: local,
        name: "B",
        destination: { kind: "new-module", path: "src/b.tsx" },
        types: { count: 1 },
      },
      "operations[0].types.count",
    ],
  ])(
    "%s refuses KST_SOURCE_REQUEST_INVALID request-shape at the request-relative field",
    (_, entry, field) => {
      expect(refusal({ operations: [entry] })).toMatchObject({
        code: "KST_SOURCE_REQUEST_INVALID",
        repair: {
          id: "fix-source-request",
          params: { component: "application_write", reason: "request-shape", field, index: 0 },
        },
      });
    },
  );

  test("an nf-refactor entry is a host input naming an NF node handle", () => {
    const entry = {
      kind: "nf-refactor",
      refactor: {
        kind: "rename",
        target: { kind: "node", path: "src/a.tsx", id: "n1", occurrence: [0] },
        name: "B",
      },
    };
    expect(ownApplicationWriteRequestV1({ operations: [entry] }, { host: true })).toEqual({
      operations: [entry],
    });
    expect(refusal({ operations: [entry] }).repair.params).toMatchObject({
      field: "operations[0].kind",
    });
    expect(
      refusal(
        { operations: [{ ...entry, refactor: { ...entry.refactor, target: "decl:a#A" } }] },
        { host: true },
      ).repair.params,
    ).toMatchObject({ field: "operations[0].refactor.target" });
    expect(refusal({ operations: [entry, entry] }, { host: true }).repair.params).toMatchObject({
      field: "operations[0].kind",
    });
  });
});

describe("a site address beside entry references (#1263)", () => {
  // Helm sends a JSX parent as a handle; the host decodes it into an address
  // object, which also has a `ref` field, and parses the operation again.
  const handle = `b3:${hex("4")}:src/app.tsx#App:s4`;
  const address = parseAuthoredSiteHandle(handle);
  const create = (parent: unknown) => ({
    kind: "instance.create",
    template: { library: "CalloutElement" },
    fills: {},
    placement: { kind: "jsx", parent, placement: { kind: "last" } },
  });

  test("a JSX parent owns as the address, as a handle or decoded, on both paths", () => {
    for (const options of [undefined, { host: true } as const]) {
      for (const parent of [handle, address]) {
        const owned = ownApplicationWriteRequestV1({ operations: [create(parent)] }, options);
        expect(owned.operations[0]).toMatchObject({ placement: { parent: address } });
      }
    }
  });

  test("an entry reference there still owns as the reference", () => {
    const owned = ownApplicationWriteRequestV1({
      operations: [
        {
          kind: "instance.create",
          template: { library: "Card" },
          fills: {},
          placement: { kind: "new-module", path: "src/card.tsx" },
        },
        create({ ref: 0 }),
      ],
    });
    expect(owned.operations[1]).toMatchObject({ placement: { parent: { ref: 0 } } });
  });
});

describe("short handles under the request's base", () => {
  const base = `b3:${hex("5")}:src/routes/tasks/[id].tsx`;
  const other = `b3:${hex("5")}:src/components/task-filters.tsx`;
  const whole = (rest: string) => `${base}${rest}`;
  /** `rest` as a read prints it in the block of base `under`: with its handle's `@` tag. */
  const printed = (rest: string, under = base) =>
    `${rest}@${authoredSiteHandleTag(`${under}${rest}`)}`;
  const refusal = (request: unknown) => {
    try {
      ownApplicationWriteRequestV1(request);
    } catch (error) {
      return error as { code: string; repair: { params: Record<string, unknown> } };
    }
    throw new Error("expected a refusal");
  };
  const jsxCreate = (parent: unknown, sibling: unknown) => ({
    kind: "instance.create",
    template: { library: "CalloutElement" },
    fills: {},
    placement: { kind: "jsx", parent, placement: { kind: "before", sibling } },
  });
  const existingCreate = (target: unknown) => ({
    kind: "instance.create",
    template: { library: "Card" },
    fills: {},
    placement: {
      kind: "existing-module",
      module: { kind: "module", path: "src/routes/tasks/[id].tsx" },
      placement: { kind: "after", target },
    },
  });
  const jsxPart = (parent: unknown) => ({
    form: { kind: "jsx", parent, placement: { kind: "last" } },
  });
  /** Each owner's operation, named by `name(short)`, and where its whole handles land. */
  const owners: readonly (readonly [string, (name: (short: string) => string) => unknown])[] = [
    [
      "jsx.property.set target",
      (name) => ({
        kind: "jsx.property.set",
        target: name("#Task:s3"),
        name: "title",
        valueExpression: '"x"',
      }),
    ],
    [
      "jsx.move target, parent and sibling",
      (name) => ({
        kind: "jsx.move",
        target: name("#Task:s3"),
        parent: name("#Task:s1"),
        placement: { kind: "after", sibling: name("#Task:s2") },
      }),
    ],
    [
      "expression.replace target",
      (name) => ({ kind: "expression.replace", target: name(":s7"), source: "2" }),
    ],
    ["rename target", (name) => ({ kind: "rename", target: name("#Task:s9"), name: "next" })],
    [
      "component.extract target",
      (name) => ({
        kind: "component.extract",
        target: name("#Task:s3"),
        name: "Row",
        destination: { kind: "new-module", path: "src/row.tsx" },
      }),
    ],
    [
      "instance.create jsx parent and sibling",
      (name) => jsxCreate(name("#Task:s1"), name("#Task:s2")),
    ],
    ["instance.create existing-module target", (name) => existingCreate(name("#Task:s4"))],
    [
      "assembly.create placements",
      (name) => ({
        kind: "assembly.create",
        blueprint: "crud",
        params: {},
        placements: jsxPart(name("#Task:s1")),
      }),
    ],
    [
      "assembly.update changes.placements",
      (name) => ({
        kind: "assembly.update",
        id: "a:abc",
        changes: { placements: jsxPart(name("#Task:s1")) },
      }),
    ],
  ];

  test.each(owners)("%s: short handles own as the whole handles they join", (_name, operation) => {
    const short = ownApplicationWriteRequestV1({ operations: [operation(printed)], base });
    expect(short).toEqual(ownApplicationWriteRequestV1({ operations: [operation(whole)] }));
    // A whole handle passes through untouched beside a base it does not share.
    expect(ownApplicationWriteRequestV1({ operations: [operation(whole)], base: other })).toEqual(
      short,
    );
    // Base and short handle joined as one string own as the whole handle.
    expect(
      ownApplicationWriteRequestV1({
        operations: [operation((rest) => `${base}${printed(rest)}`)],
      }),
    ).toEqual(short);
  });

  test.each(owners)(
    "%s: a short handle printed under another base, with another row's tag or without its tag, refuses KST_SOURCE_REQUEST_INVALID",
    (_name, operation) => {
      const notPrinted = ` was not printed under base ${JSON.stringify(base)}. `;
      for (const [name, message] of [
        [(rest: string) => printed(rest, other), notPrinted],
        // Another row's tag from the block whose base is sent.
        [(rest: string) => `${rest}@${authoredSiteHandleTag(`${base}#Task:s99`)}`, notPrinted],
        [(rest: string) => rest, notPrinted],
        [(rest: string) => `${base}${printed(rest, other)}`, "'s tag does not match its base. "],
      ] as const) {
        const error = refusal({ operations: [operation(name)], base });
        expect(error.code).toBe("KST_SOURCE_REQUEST_INVALID");
        expect(error.repair.params).toMatchObject({ reason: "request-shape", index: 0 });
        expect((error as unknown as Error).message).toContain(message);
        expect((error as unknown as Error).message).toContain(
          "Copy the row's short handle again, exactly as printed, from the block whose base you send.",
        );
      }
    },
  );

  test.each(owners)(
    "%s: a short handle without base refuses KST_SOURCE_REQUEST_INVALID",
    (_name, operation) => {
      const error = refusal({ operations: [operation(printed)] });
      expect(error.code).toBe("KST_SOURCE_REQUEST_INVALID");
      expect(error.repair.params).toMatchObject({ reason: "request-shape", index: 0 });
      const message = (error as unknown as Error).message;
      // The call's base first, then the whole handle for another block, then a read that gives both.
      expect(message).toMatch(/ is a short handle and the call has no base\. /u);
      expect(message).toContain(
        'Resend the call with a top-level base: the base of the block you copied it from, whose first line in the application_read result is "<list> <base>".',
      );
      expect(message).toContain(
        "A short handle from another block goes as its whole handle instead: that block's base followed by the short handle, as one string.",
      );
      expect(message).toContain(
        "If you no longer have that result, call application_read on the node again and copy base and short handles from the new result.",
      );
      expect(message).not.toContain("leading");
    },
  );

  test("a whole handle sent behind a # names the whole handle to send", () => {
    // The trial's spelling: `#` before the base and site id, with no base field.
    const value = `#${base}:s0`;
    const error = refusal({
      operations: [
        { kind: "jsx.property.set", target: value, name: "title", valueExpression: '"x"' },
      ],
    });
    expect(error.code).toBe("KST_SOURCE_REQUEST_INVALID");
    expect(error.repair.params).toMatchObject({
      reason: "request-shape",
      field: "operations[0].target",
    });
    expect((error as unknown as Error).message).toBe(
      `target ${JSON.stringify(value)} is a whole handle behind a leading #: send ${JSON.stringify(`${base}:s0`)}.`,
    );
  });

  test("a move's first short handle without base names its field", () => {
    const move = (parent: string, sibling: string) => ({
      kind: "jsx.move",
      target: whole("#Task:s3"),
      parent,
      placement: { kind: "before", sibling },
    });
    for (const [request, field] of [
      [move("#Task:s1", "#Task:s2"), "parent"],
      [move(whole("#Task:s1"), "#Task:s2"), "placement.sibling"],
    ] as const)
      expect(refusal({ operations: [request] }).repair.params.field).toMatch(
        new RegExp(`${field.replace(".", "\\.")}$`, "u"),
      );
  });

  test("a cross-module move: a short parent under base, the other module's site whole", () => {
    const owned = ownApplicationWriteRequestV1({
      base,
      operations: [
        {
          kind: "jsx.move",
          target: `${other}#TaskFilters:s2`,
          parent: printed("#Task:s1"),
          placement: { kind: "last" },
        },
      ],
    });
    expect(owned.operations[0]).toMatchObject({
      target: `${other}#TaskFilters:s2`,
      parent: whole("#Task:s1"),
    });
  });

  test.each([
    ["a handle", `${base}#Task:s1`],
    ["a path without a roster id", "src/routes/tasks/[id].tsx"],
    ["a list of bases", [base]],
    ["a number", 5],
  ])("a base that is %s refuses KST_SOURCE_REQUEST_INVALID at base", (_name, value) => {
    const error = refusal({ operations: [{ kind: "area.create", slug: "a" }], base: value });
    expect(error.code).toBe("KST_SOURCE_REQUEST_INVALID");
    expect(error.repair.params).toMatchObject({ field: "base" });
    expect((error as unknown as Error).message).toContain(`base ${JSON.stringify(value)} is not`);
  });

  test("an operation carries no base of its own", () => {
    const error = refusal({
      operations: [{ kind: "jsx.remove", target: "#Task:s3", base }],
    });
    expect(error.repair.params).toMatchObject({ field: "operations[0].base", index: 0 });
  });

  test("the request schema takes base and short handles, and refuses another base", () => {
    const valid = (value: unknown) =>
      new AjvJsonSchemaValidator().getValidator({
        type: "object",
        properties: APPLICATION_WRITE_REQUEST_PROPERTIES_V1,
        required: ["operations"],
        additionalProperties: false,
        $defs: APPLICATION_WRITE_REQUEST_DEFINITIONS_V1,
      } as never)(value).valid;
    for (const [, operation] of owners)
      expect(valid({ operations: [operation(printed)], base })).toBe(true);
    expect(valid({ operations: [operation0()], base: [base] })).toBe(false);
    expect(valid({ operations: [operation0()], base: `${base}#Task:s1` })).toBe(false);
    function operation0() {
      return { kind: "jsx.remove", target: "#Task:s3" };
    }
  });

  test("set_program_attachment anchors join base", () => {
    const declaration = (anchor: string) => ({
      operations: [
        {
          operationId: "mark",
          kind: "insert-after",
          anchor,
          entry: { modulePath: "karst-programs/p/p.tsx", exportName: "Mark" },
        },
      ],
    });
    expect(
      ownSourceTargetAttachmentDeclarationV1(declaration(printed("#Task:s3")), "attachment", base),
    ).toEqual(ownSourceTargetAttachmentDeclarationV1(declaration(whole("#Task:s3"))));
    expect(() => ownSourceTargetAttachmentDeclarationV1(declaration(printed("#Task:s3")))).toThrow(
      /is a short handle and the call has no base\. /u,
    );
    expect(() =>
      ownSourceTargetAttachmentDeclarationV1(
        declaration(printed("#Task:s3", other)),
        "attachment",
        base,
      ),
    ).toThrow(/ was not printed under base /u);
  });
});

describe("app.update", () => {
  const routable = { routable: true } as const;
  const refusal = (request: unknown, options?: { routable: true }) => {
    try {
      ownApplicationWriteRequestV1(request, options);
    } catch (error) {
      return error as { code: string; repair: { id: string; params: Record<string, unknown> } };
    }
    throw new Error("expected a refusal");
  };
  const check = new AjvJsonSchemaValidator().getValidator({
    type: "object",
    properties: APPLICATION_WRITE_REQUEST_PROPERTIES_V1,
    required: ["operations"],
    additionalProperties: false,
    $defs: APPLICATION_WRITE_REQUEST_DEFINITIONS_V1,
  } as never);
  const full = {
    kind: "app.update",
    name: "Northwind Bakery",
    description: "Order bread for pickup.",
    tagline: "Fresh every morning",
    footer: null,
    navLayout: "header",
    theme: {
      preset: "mono",
      colors: { primary: "oklch(0.55 0.15 40)", "primary-foreground": "#fff", accent: null },
      darkColors: { primary: "hsl(30 80% 60%)" },
      fonts: { body: "sans", heading: "serif" },
      radius: "0.75rem",
      mode: "dark",
    },
  };
  const colorExpected =
    "a CSS color: #rgb, #rrggbb or #rrggbbaa, or oklch(), oklab(), rgb(), hsl(), hwb(), lab() or lch() of three space-separated numbers and an optional / alpha, such as oklch(0.55 0.12 40) or hsl(30 80% 60% / 0.5)";

  test("a theme color is one the browser computes: each component of the kind its position takes", () => {
    for (const color of [
      "#fff",
      "#336699cc",
      "oklch(0.55 0.15 40)",
      "oklch(55% 0.15 40deg / 50%)",
      "hsl(30 80% 60% / 0.5)",
      "hsl(120, 50%, 50%)",
      "rgba(1, 2, 3, 0.5)",
      "rgb(10% 20% 30%)",
      "lab(50 20 -30)",
      "oklch(0.5 none 40)",
    ])
      expect([color, isAppThemeColorV1(color)]).toEqual([color, true]);
    for (const color of [
      "red",
      "#ffff0",
      "oklch(0.5 0.1 40 0.5)",
      "hsl(120, 50, 50)",
      "rgb(1,2 3)",
      "rgb(1/2/3)",
      "oklch(50deg 0.1 40)",
      "rgb(1, 2%, 3)",
      "lab(50, 20, 30)",
      "hsl(30 80 60)",
      "oklch(0.5 0.1 40 / 1 / 2)",
    ])
      expect([color, isAppThemeColorV1(color)]).toEqual([color, false]);
  });

  test("one entry owns exactly on the tool's request, and its schema admits it", () => {
    expect(ownApplicationWriteRequestV1({ operations: [full] }, routable)).toEqual({
      operations: [full],
    });
    expect(check({ operations: [full] }).valid).toBe(true);
    expect(check({ operations: [{ kind: "app.update", theme: { radius: null } }] }).valid).toBe(
      true,
    );
    expect(check({ operations: [{ kind: "app.update", navLayout: null }] }).valid).toBe(true);
    expect(check({ operations: [{ kind: "app.update", navLayout: "top" }] }).valid).toBe(false);
    expect(
      check({ operations: [{ kind: "app.update", theme: { colors: { x: "#fff" } } }] }).valid,
    ).toBe(false);
  });

  test("beside other entries it owns as one of them, on any path; alone, only on the tool's", () => {
    const batch = { operations: [{ kind: "area.create", slug: "a" }, full] };
    expect(ownApplicationWriteRequestV1(batch, routable)).toEqual(batch);
    expect(ownApplicationWriteRequestV1(batch, { host: true })).toEqual(batch);
    expect(refusal({ operations: [full] }).repair.params).toMatchObject({
      reason: "request-shape",
      field: "operations[0].kind",
      expected: "a request of this one operation",
    });
  });

  test.each<readonly [string, Record<string, unknown>, string, string]>([
    ["no field", {}, "operations[0].kind", "name, description, tagline, footer, navLayout, theme"],
    [
      "an unknown navigation layout",
      { navLayout: "top" },
      "operations[0].navLayout",
      "one of sidebar, header, header-sidebar, or null",
    ],
    [
      "an empty name",
      { name: " " },
      "operations[0].name",
      "one line of text, 1 to 80 characters, or null",
    ],
    [
      "a footer with a line break",
      { footer: "a\nb" },
      "operations[0].footer",
      "one line of text, 1 to 200 characters, or null",
    ],
    [
      "an empty theme",
      { theme: {} },
      "operations[0].theme",
      "{preset?, colors?, darkColors?, fonts?, radius?, mode?} with at least one",
    ],
    [
      "an unknown preset",
      { theme: { preset: "Starry Night" } },
      "operations[0].theme.preset",
      `one of ${CATALOG_THEMES.map((theme) => theme.id).join(", ")}, or null`,
    ],
    [
      "an unknown color variable",
      { theme: { colors: { "--primary": "#fff" } } },
      "operations[0].theme.colors.--primary",
      "background, foreground, card, card-foreground, popover, popover-foreground, primary, primary-foreground, secondary, secondary-foreground, muted, muted-foreground, accent, accent-foreground, destructive, destructive-foreground, border, input, ring, sidebar, sidebar-foreground, sidebar-primary, sidebar-primary-foreground, sidebar-accent, sidebar-accent-foreground, sidebar-border, sidebar-ring",
    ],
    [
      "a color carrying another declaration",
      { theme: { colors: { primary: "#fff; color: red" } } },
      "operations[0].theme.colors.primary",
      colorExpected,
    ],
    [
      "a color function of a variable",
      { theme: { colors: { primary: "oklch(var(--x) 0.1 40)" } } },
      "operations[0].theme.colors.primary",
      colorExpected,
    ],
    [
      "a named color",
      { theme: { darkColors: { primary: "red" } } },
      "operations[0].theme.darkColors.primary",
      colorExpected,
    ],
    [
      "a font outside the list",
      { theme: { fonts: { body: "Inter" } } },
      "operations[0].theme.fonts.body",
      "sans, system, serif, mono",
    ],
    [
      "a radius that is no length",
      { theme: { radius: "large" } },
      "operations[0].theme.radius",
      "a CSS length in rem, px or em, such as 0.5rem, or 0",
    ],
    [
      "an unknown mode",
      { theme: { mode: "auto" } },
      "operations[0].theme.mode",
      "light, dark, system",
    ],
  ])(
    "%s refuses KST_SOURCE_REQUEST_INVALID naming the field and its values",
    (_name, fields, field, expected) => {
      const error = refusal({ operations: [{ kind: "app.update", ...fields }] }, routable);
      expect([error.code, error.repair.params]).toEqual([
        "KST_SOURCE_REQUEST_INVALID",
        { component: "application_write", reason: "request-shape", field, expected, index: 0 },
      ]);
    },
  );
});
