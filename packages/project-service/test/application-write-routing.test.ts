/**
 * One `application_write` entry where a batch cannot run: a dirty draft, a draft-only turn, a
 * program, a repair or a detach. Which requests route (`applicationWriteRouteV1`), that each routed
 * kind reaches its catalog branch through the real tool, host and coordinator, and the one result
 * shape, live and recovered, on a mock adapter. A remove's state carry on a real runtime is
 * `application-write-state-carry.test.ts`.
 */
import { describe, expect, test } from "vitest";
import { createSourceTargetToolSurfaceV1 } from "@karst/authoring-surface/source-target-tools";
import { ownApplicationWriteRequestV1 } from "@karst/authoring-surface/application-projection-contract";
import { applicationWriteRouteV1 } from "../src/application-write-route.js";
import { PROGRAM_METADATA_REFUSAL } from "../src/source-target-authoring.js";
import {
  ROUTED_ASSEMBLY,
  ROUTED_REMOVAL,
  ROUTED_TEMPLATE,
  routingHarness,
  routingInvocation,
} from "./helpers/application-write-routing.js";

const CREATE = {
  kind: "instance.create",
  template: { library: "Card" },
  fills: { title: { kind: "literal", value: "Hello" } },
  placement: { kind: "new-module", path: "src/Card.tsx" },
};
const { kind: _kind, ...FILL } = CREATE;
const ASSEMBLY_CREATE = { kind: "assembly.create", blueprint: "Crud", params: { title: "Notes" } };
const UPDATE = {
  kind: "instance.update",
  id: "i:k1",
  changes: { fills: { title: { kind: "literal", value: "New" } } },
};
const ASSEMBLY_UPDATE = {
  kind: "assembly.update",
  id: "a:k1",
  changes: { params: { title: "T" } },
};
const REPAIR = {
  kind: "instance.update",
  id: "i:k1",
  changes: { repair: { kind: "upgrade", versions: "current" } },
};
const ASSEMBLY_REPAIR = {
  kind: "assembly.update",
  id: "a:k1",
  changes: { repair: { kind: "skip", part: "list" } },
};
const REBIND = {
  kind: "instance.update",
  id: "i:k1",
  changes: { repair: { kind: "rebind", item: "project:src/Card.tsx#Card" } },
};
const REMOVE = { kind: "instance.remove", id: "i:k1", collections: "remove" };
const ASSEMBLY_REMOVE = { kind: "assembly.remove", id: "a:k1" };
const DETACH = { kind: "instance.detach", id: "i:k1" };
const ASSEMBLY_DETACH = { kind: "assembly.detach", id: "a:k1", part: "list" };
const TAG = { kind: "member.tag", node: "decl:app#App", area: "billing" };

const route = (
  operations: readonly object[],
  facts: Partial<Parameters<typeof applicationWriteRouteV1>[1]> = {},
) =>
  applicationWriteRouteV1(ownApplicationWriteRequestV1({ operations }, { routable: true }), {
    target: "project",
    dirty: false,
    draftOnly: false,
    ...facts,
  });

describe("a refused accept", () => {
  test("an approval with nothing pending refuses: it saved nothing, so a no-op would read as done", async () => {
    const h = routingHarness();
    const confirmation = {
      assessmentId: `aa2_b3:${"a".repeat(32)}`,
      reasons: ["destructive-change"],
    };
    const result = await h.tool("accept_draft", { confirmation }, 79);
    expect(result).toMatchObject({
      status: "refused",
      diagnostics: [
        { code: "KST_CONFIRMATION_STALE", repair: { params: { reason: "draft-changed" } } },
      ],
    });
    expect((await h.tool("accept_draft", {}, 80)).status).toBe("unchanged");
  });
});

describe("which requests route", () => {
  test.each<readonly [string, readonly object[], object]>([
    ["a clean project create", [CREATE], {}],
    ["a clean project assembly create", [ASSEMBLY_CREATE], {}],
    ["a clean normal update", [UPDATE], {}],
    ["a clean remove", [REMOVE], {}],
    ["two entries on a dirty draft", [CREATE, UPDATE], { dirty: true }],
    ["two entries in a draft-only turn", [CREATE, UPDATE], { draftOnly: true }],
    ["two entries on a program", [UPDATE, REMOVE], { target: "program" }],
    ["a create with an area on a dirty draft", [{ ...CREATE, area: "billing" }], { dirty: true }],
    [
      "an assembly create with an area in a draft-only turn",
      [{ ...ASSEMBLY_CREATE, area: "billing" }],
      { draftOnly: true },
    ],
    ["an entry of another kind on a dirty draft", [TAG], { dirty: true }],
    ["an entry of another kind on a program", [TAG], { target: "program" }],
  ])("%s stays a batch", (_, operations, facts) => {
    expect(route(operations, facts)).toBeUndefined();
  });

  test.each<readonly [string, object, object, object]>([
    ["a dirty create", CREATE, { dirty: true }, { operation: "fill-template", templateFill: FILL }],
    [
      "a draft-only create",
      CREATE,
      { draftOnly: true },
      { operation: "fill-template", templateFill: FILL },
    ],
    [
      "a program create",
      CREATE,
      { target: "program" },
      { operation: "fill-template", templateFill: FILL },
    ],
    [
      "a dirty rebind",
      REBIND,
      { dirty: true },
      {
        operation: "catalog-instance-update",
        instanceId: "i:k1",
        catalogChanges: REBIND.changes,
      },
    ],
    [
      "a dirty normal update",
      UPDATE,
      { dirty: true },
      { operation: "catalog-instance-update", instanceId: "i:k1", catalogChanges: UPDATE.changes },
    ],
    [
      "a draft-only assembly update",
      ASSEMBLY_UPDATE,
      { draftOnly: true },
      {
        operation: "catalog-assembly-update",
        assemblyId: "a:k1",
        catalogChanges: ASSEMBLY_UPDATE.changes,
      },
    ],
    [
      "a clean repair",
      REPAIR,
      {},
      { operation: "catalog-instance-update", instanceId: "i:k1", catalogChanges: REPAIR.changes },
    ],
    [
      "a clean assembly repair",
      ASSEMBLY_REPAIR,
      {},
      {
        operation: "catalog-assembly-update",
        assemblyId: "a:k1",
        catalogChanges: ASSEMBLY_REPAIR.changes,
      },
    ],
    ["a clean detach", DETACH, {}, { operation: "catalog-instance-detach", instanceId: "i:k1" }],
    [
      "a clean assembly detach of one part",
      ASSEMBLY_DETACH,
      {},
      { operation: "catalog-assembly-detach", assemblyId: "a:k1", assemblyPart: "list" },
    ],
    [
      "a clean assembly detach of the whole",
      { kind: "assembly.detach", id: "a:k1" },
      {},
      { operation: "catalog-assembly-detach", assemblyId: "a:k1" },
    ],
    [
      "a dirty remove",
      REMOVE,
      { dirty: true },
      { operation: "catalog-instance-remove", instanceId: "i:k1", collections: "remove" },
    ],
    [
      "a program assembly remove",
      ASSEMBLY_REMOVE,
      { target: "program" },
      { operation: "catalog-assembly-remove", assemblyId: "a:k1" },
    ],
  ])("%s routes", (_, entry, facts, rewritten) => {
    expect(route([entry], facts)).toEqual({
      routed: (entry as { kind: string }).kind,
      ...rewritten,
    });
  });

  test("a routed assembly create's fill is its entry's fields without kind", () => {
    const { kind: _assembly, ...blueprint } = ASSEMBLY_CREATE;
    expect(route([ASSEMBLY_CREATE], { dirty: true })).toMatchObject({ templateFill: blueprint });
  });
});

describe("each routed kind reaches its catalog branch and serves its one entry", () => {
  test("a create on a dirty draft joins the draft: no batch, status drafted, and recovery serves the live shape", async () => {
    const h = routingHarness();
    await h.dirty();
    const { index, result } = await h.entry(CREATE);
    expect(h.prepareBatch).not.toHaveBeenCalled();
    expect(h.prepareTemplateFills.mock.calls[0]![0]).toEqual([
      { template: CREATE.template, fills: CREATE.fills, placement: CREATE.placement },
    ]);
    expect(h.prepareTemplateFills.mock.calls[0]![2].tool).toBe("application_write");
    expect(result.status).toBe("drafted");
    expect(result.entries).toEqual([
      {
        index: 0,
        outcome: "drafted",
        instance: { id: "i:made" },
        name: ROUTED_TEMPLATE.name,
        declared: ROUTED_TEMPLATE.declared,
        covered: true,
        link: "absent",
      },
    ]);
    expect(result.skippedChecks).toEqual(ROUTED_TEMPLATE.skippedChecks);
    for (const field of ["routed", "template", "instance", "assembly", "parts", "covered"])
      expect(result, field).not.toHaveProperty(field);
    expect(h.validate("application_write", result)).toMatchObject({ valid: true });
    const recovered = await h.recover(index);
    expect(recovered).toMatchObject({ outcome: "recovered", result });
    expect(recovered.result).toEqual(result);
    expect(h.validate("recover_write", recovered)).toMatchObject({ valid: true });
  });

  test("an existing-module create on a dirty draft carries the filler's unrendered to its entry, live and recovered", async () => {
    const h = routingHarness();
    await h.dirty();
    const { index, result } = await h.entry({
      ...CREATE,
      placement: {
        kind: "existing-module",
        module: { kind: "module", path: "src/App.tsx" },
        placement: { kind: "start" },
      },
    });
    expect(result.status).toBe("drafted");
    expect(result.entries).toMatchObject([{ index: 0, outcome: "drafted", unrendered: true }]);
    expect(h.validate("application_write", result)).toMatchObject({ valid: true });
    const recovered = await h.recover(index);
    expect(recovered.result).toEqual(result);
    expect(h.validate("recover_write", recovered)).toMatchObject({ valid: true });
  });

  test("an assembly create in a draft-only turn joins the clean draft and lists the tool's parts", async () => {
    const h = routingHarness();
    const release = h.draftOnly();
    const { index, result } = await h.entry(ASSEMBLY_CREATE);
    release();
    expect(h.prepareBatch).not.toHaveBeenCalled();
    expect(h.prepareTemplateFills.mock.calls[0]![2].tool).toBe("application_write");
    expect(h.save).not.toHaveBeenCalled();
    expect(result.status).toBe("drafted");
    expect(result.draft.dirty).toBe(true);
    expect(result.entries).toEqual([
      {
        index: 0,
        outcome: "drafted",
        assembly: ROUTED_ASSEMBLY.assembly,
        parts: ROUTED_ASSEMBLY.parts,
        covered: true,
      },
    ]);
    expect(h.validate("application_write", result)).toMatchObject({ valid: true });
    expect((await h.recover(index)).result).toEqual(result);
  });

  test("a CRUD create joining the draft reports each relationship field's related list skipped draft", async () => {
    const h = routingHarness();
    await h.dirty();
    const { index, result } = await h.entry({
      kind: "assembly.create",
      blueprint: "CRUD",
      params: {
        collection: "deals",
        titleField: "title",
        fields: [
          { name: "title", type: "text" },
          { name: "customer", type: "relationship", collection: "customers" },
        ],
      },
    });
    expect(result.status).toBe("drafted");
    // Only a batch appends related lists; the draft's create says so instead of saying nothing.
    expect(result.entries).toMatchObject([
      {
        index: 0,
        outcome: "drafted",
        related: [{ field: "customer", collection: "customers", skipped: "draft" }],
      },
    ]);
    expect(result).not.toHaveProperty("related");
    expect(h.validate("application_write", result)).toMatchObject({ valid: true });
    expect((await h.recover(index)).result).toEqual(result);
  });

  test("a clean repair saves directly through its planned update and recovers its live shape; a lost reply answers its revision", async () => {
    const h = routingHarness();
    const { index, result: saved } = await h.entry(REPAIR);
    expect(h.prepareBatch).not.toHaveBeenCalled();
    expect(h.prepareInstanceUpdate.mock.calls[0]![0]).toEqual({
      kind: "update",
      id: "i:k1",
      repair: REPAIR.changes.repair,
    });
    expect(saved).toMatchObject({
      status: "saved",
      entries: [{ index: 0, outcome: "changed", instance: { id: "i:k1" } }],
    });
    const recovered = await h.recover(index);
    expect(recovered.result).toEqual(saved);
    expect(recovered.result).not.toHaveProperty("routed");
    expect(recovered.result).not.toHaveProperty("instance");
    expect(h.validate("recover_write", recovered)).toMatchObject({ valid: true });
    // The retry that sends the request again gets what recovery got.
    expect(await h.write({ operations: [REPAIR] }, index)).toEqual(recovered.result);
    expect(h.save).toHaveBeenCalledTimes(1);
    // A save whose reply was lost after its commit answers what the commit recorded: its
    // revision, without entries.
    h.faults.next = "after";
    const { result: lost } = await h.entry(REPAIR);
    expect(lost).toMatchObject({ status: "saved", savedBasis: expect.anything() });
    expect(lost).not.toHaveProperty("entries");
    expect(h.validate("application_write", lost)).toMatchObject({ valid: true });
    expect(h.save).toHaveBeenCalledTimes(2);
  });

  test("an assembly repair names its assembly and its dropped overrides", async () => {
    const h = routingHarness();
    const { result } = await h.entry(ASSEMBLY_REPAIR);
    expect(h.prepareInstanceUpdate.mock.calls[0]![0]).toMatchObject({ kind: "assembly-update" });
    expect(result.entries).toEqual([
      {
        index: 0,
        outcome: "changed",
        assembly: { id: "a:k1" },
        dropped: { list: ["root/title"] },
      },
    ]);
    expect(h.validate("application_write", result)).toMatchObject({ valid: true });
  });

  test("a rebind on a dirty draft joins it through the marker branch and saves with admission", async () => {
    const h = routingHarness();
    await h.dirty();
    const { result } = await h.entry(REBIND);
    expect(h.instances.mock.calls[0]![0]).toEqual({
      kind: "update",
      id: "i:k1",
      repair: REBIND.changes.repair,
    });
    expect(h.prepareInstanceUpdate).not.toHaveBeenCalled();
    expect(result.status).toBe("saved");
    expect(result.entries).toEqual([{ index: 0, outcome: "changed", instance: { id: "i:k1" } }]);
    expect(h.validate("application_write", result)).toMatchObject({ valid: true });
  });

  test.each([
    ["a detach", DETACH, { kind: "detach", id: "i:k1" }, { instance: { id: "i:k1" } }],
    [
      "an assembly detach of one part",
      ASSEMBLY_DETACH,
      { kind: "assembly-detach", id: "a:k1", part: "list" },
      { assembly: { id: "a:k1", part: "list" } },
    ],
  ])("%s on a clean draft saves through the marker branch", async (_, entry, query, named) => {
    const h = routingHarness();
    const { index, result } = await h.entry(entry);
    expect(h.prepareBatch).not.toHaveBeenCalled();
    expect(h.instances.mock.calls[0]![0]).toEqual(query);
    expect(result.status).toBe("saved");
    expect(result.entries).toEqual([{ index: 0, outcome: "changed", ...named }]);
    expect(h.validate("application_write", result)).toMatchObject({ valid: true });
    expect((await h.recover(index)).result).toEqual(result);
  });

  test("a detach of an assembly part names the instance and its membership", async () => {
    const h = routingHarness({
      plan: {
        kind: "planned",
        basis: "instance-basis",
        files: [{ path: "src/App.tsx", source: "export const value = 2;\n" }],
        assembly: { id: "a:k1", part: "list" },
      },
    });
    const { result } = await h.entry(DETACH);
    expect(result.entries).toEqual([
      {
        index: 0,
        outcome: "changed",
        instance: { id: "i:k1" },
        assembly: { id: "a:k1", part: "list" },
      },
    ]);
    expect(h.validate("application_write", result)).toMatchObject({ valid: true });
  });

  test.each([
    ["a remove", REMOVE, "remove", { instance: { id: "i:k1" } }],
    ["an assembly remove", ASSEMBLY_REMOVE, "assembly-remove", { assembly: { id: "a:k1" } }],
  ])(
    "%s on a dirty draft takes the catalog removal and reports it",
    async (_, entry, kind, named) => {
      const h = routingHarness();
      await h.dirty();
      const { result } = await h.entry(entry);
      expect(h.prepareBatch).not.toHaveBeenCalled();
      expect(h.instances.mock.calls[0]![0]).toMatchObject({ kind });
      expect(result.status).toBe("saved");
      expect(result.entries).toEqual([
        { index: 0, outcome: "changed", ...named, removal: ROUTED_REMOVAL },
      ]);
      expect(h.validate("application_write", result)).toMatchObject({ valid: true });
    },
  );

  test("a removal whose admission refuses stays drafted, as the tool's does, naming what it removed", async () => {
    const admission = [
      {
        code: "KST_SOURCE_REQUEST_INVALID",
        fault: "user",
        message: "refused",
        repair: { id: "fix-source-request", params: { component: "x", reason: "request-shape" } },
      },
    ];
    const h = routingHarness({ admission });
    await h.dirty();
    const { result } = await h.entry(REMOVE);
    expect(result).toMatchObject({
      status: "drafted",
      diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }],
    });
    expect(result.entries).toEqual([
      { index: 0, outcome: "drafted", instance: { id: "i:k1" }, removal: ROUTED_REMOVAL },
    ]);
    expect(h.save).not.toHaveBeenCalled();
    expect(h.validate("application_write", result)).toMatchObject({ valid: true });
  });

  test("a refused routed entry reads refused, and a normal update keeps the tool's draft rule", async () => {
    const dirty = routingHarness();
    await dirty.dirty();
    const { index, result } = await dirty.entry(UPDATE);
    expect(result).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_WORKING_DRAFT_PENDING",
          repair: { params: { tool: "application_write" } },
        },
      ],
      entries: [{ index: 0, outcome: "refused" }],
    });
    expect(dirty.prepareInstanceUpdate).not.toHaveBeenCalled();
    expect(dirty.validate("application_write", result)).toMatchObject({ valid: true });
    expect((await dirty.recover(index)).result).toEqual(result);

    const assembly = routingHarness();
    await assembly.dirty();
    expect((await assembly.entry(ASSEMBLY_UPDATE)).result).toMatchObject({
      status: "refused",
      diagnostics: [
        { code: "KST_WORKING_DRAFT_PENDING", repair: { params: { tool: "application_write" } } },
      ],
    });

    for (const entry of [UPDATE, REPAIR, ASSEMBLY_REPAIR]) {
      const turn = routingHarness();
      const release = turn.draftOnly();
      expect((await turn.entry(entry)).result).toMatchObject({
        status: "refused",
        diagnostics: [{ code: "KST_DRAFT_TURN_WRITE_REFUSED" }],
        entries: [{ index: 0, outcome: "refused" }],
      });
      release();
    }
  });

  test("a draft-only detach, rebind and remove join the draft unsaved", async () => {
    for (const entry of [DETACH, REBIND, REMOVE]) {
      const h = routingHarness();
      const release = h.draftOnly();
      const { result } = await h.entry(entry);
      release();
      expect(result, entry.kind).toMatchObject({
        status: "drafted",
        entries: [{ index: 0, outcome: "drafted", instance: { id: "i:k1" } }],
      });
      expect(h.prepare).not.toHaveBeenCalled();
      expect(h.save).not.toHaveBeenCalled();
    }
  });
});

describe("what stays a batch", () => {
  test("a clean project create and remove run as batches, with no routed marker", async () => {
    for (const entry of [CREATE, REMOVE]) {
      const h = routingHarness();
      const { result } = await h.entry(entry);
      expect(h.prepareBatch, entry.kind).toHaveBeenCalledTimes(1);
      expect(h.prepareTemplateFills).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        status: "saved",
        entries: [{ index: 0, outcome: "changed" }],
      });
    }
  });

  test("a replay returns its stored result even when the draft changed, so it does not re-route", async () => {
    const h = routingHarness();
    const { index, result } = await h.entry(CREATE);
    expect(h.prepareBatch).toHaveBeenCalledTimes(1);
    await h.dirty();
    expect(await h.write({ operations: [CREATE] }, index)).toEqual(result);
    expect(h.prepareBatch).toHaveBeenCalledTimes(1);
    expect(h.prepareTemplateFills).not.toHaveBeenCalled();
  });

  test("the routing field is part of the fingerprint: Helm's form of a request is another request", async () => {
    const h = routingHarness();
    const { index } = await h.entry(CREATE);
    await expect(
      h.coordinator.mutate({
        invocationId: routingInvocation(index),
        attachmentKey: "conversation",
        operation: "application-write",
        applicationWrite: { operations: [CREATE] } as never,
      }),
    ).rejects.toThrow("invocation retry changed its exact target request");
  });

  test.each<readonly [string, readonly object[]]>([
    ["a detach beside another entry", [UPDATE, DETACH]],
    ["a repair beside another entry", [TAG, REPAIR]],
  ])(
    "%s refuses KST_SOURCE_REQUEST_INVALID in the owner, before the host",
    async (_, operations) => {
      const h = routingHarness();
      expect(await h.write({ operations })).toMatchObject({
        outcome: "refused",
        diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID", repair: { params: { index: 1 } } }],
      });
      expect(h.prepareBatch).not.toHaveBeenCalled();
      expect(h.instances).not.toHaveBeenCalled();
    },
  );

  test("a forward reference in a detach refuses KST_APPLICATION_REFERENCE_UNRESOLVED, not as a routed write", async () => {
    const h = routingHarness();
    expect(
      await h.write({ operations: [{ kind: "instance.detach", id: { ref: 0 } }] }),
    ).toMatchObject({
      outcome: "refused",
      diagnostics: [
        { code: "KST_APPLICATION_REFERENCE_UNRESOLVED", repair: { params: { reason: "forward" } } },
      ],
    });
    expect(h.instances).not.toHaveBeenCalled();
  });

  test("Helm's write never routes: on a dirty draft it refuses as a batch, and a detach or repair refuses in the owner", async () => {
    const h = routingHarness();
    await h.dirty();
    const helm = (operations: readonly object[], index: number) =>
      h.host.mutate(
        { kind: "project" },
        {
          context: {
            revision: 1,
            transport: "program-direct",
            invocationId: routingInvocation(index),
            attachment: { revision: 1, client: "other", key: "conversation" },
          },
          operation: "application-write",
          applicationWrite: { operations } as never,
        },
      );
    expect(await helm([CREATE], 900)).toMatchObject({
      status: "refused",
      diagnostics: [
        { code: "KST_WORKING_DRAFT_PENDING", repair: { params: { tool: "application_write" } } },
      ],
    });
    expect(h.prepareTemplateFills).not.toHaveBeenCalled();
    await expect(helm([DETACH], 901)).rejects.toMatchObject({ code: "KST_SOURCE_REQUEST_INVALID" });
    await expect(helm([REPAIR], 902)).rejects.toMatchObject({ code: "KST_SOURCE_REQUEST_INVALID" });
  });
});

describe("confirmation and metadata follow where the write lands", () => {
  const assessment = {
    assessmentId: `aa2_b3:${"f".repeat(32)}` as const,
    reasons: ["destructive-change"],
  };

  test("an approval relays and saves on a normal update on a clean draft, which is a batch", async () => {
    const h = routingHarness({ assessment });
    const { result: held } = await h.entry(UPDATE);
    expect(h.prepareBatch).toHaveBeenCalledTimes(1);
    expect(h.prepareInstanceUpdate).not.toHaveBeenCalled();
    expect(held).toMatchObject({
      status: "confirmation-required",
      confirmation: assessment,
    });
    expect(h.validate("application_write", held)).toMatchObject({ valid: true });
    expect(h.save).not.toHaveBeenCalled();
    const { result: saved } = await h.entry(UPDATE, { confirmation: assessment });
    expect(h.confirmationPlan).toHaveBeenCalledTimes(1);
    expect(saved).toMatchObject({
      status: "saved",
      entries: [{ index: 0, outcome: "changed" }],
    });
    expect(h.prepareInstanceUpdate).not.toHaveBeenCalled();
    expect(h.save).toHaveBeenCalledTimes(1);
  });

  test("an approval relays and saves on a routed repair", async () => {
    const h = routingHarness({ assessment });
    const { result: held } = await h.entry(REPAIR);
    expect(held).toMatchObject({
      status: "confirmation-required",
      confirmation: assessment,
    });
    // A held result carries no entries, and neither the marker nor the moved fields.
    expect(held).not.toHaveProperty("entries");
    expect(held).not.toHaveProperty("routed");
    expect(h.validate("application_write", held)).toMatchObject({ valid: true });
    expect(h.save).not.toHaveBeenCalled();
    const { result: saved } = await h.entry(REPAIR, { confirmation: assessment });
    expect(h.confirmationPlan).toHaveBeenCalledTimes(1);
    expect(saved).toMatchObject({
      status: "saved",
      entries: [{ index: 0, outcome: "changed", instance: { id: "i:k1" } }],
    });
    expect(h.save).toHaveBeenCalledTimes(1);
    // A stale approval asks again.
    const { result: stale } = await routingHarness({ assessment }).entry(REPAIR, {
      confirmation: { ...assessment, reasons: ["other"] },
    });
    expect(stale).toMatchObject({
      status: "confirmation-required",
      diagnostics: [{ code: "KST_CONFIRMATION_STALE" }],
    });
  });

  test("a project repair forwards its metadata to the save", async () => {
    const h = routingHarness();
    const metadata = { title: "Upgrade the card" };
    await h.entry(REPAIR, { metadata });
    expect(h.save).toHaveBeenCalledTimes(1);
    expect(h.save.mock.calls[0]![1]).toEqual({
      invocation: expect.anything(),
      metadata: { ...metadata, milestoneId: null },
    });
  });

  test("a create that joins the draft merges its metadata and ignores its confirmation", async () => {
    const h = routingHarness();
    await h.dirty();
    const { result } = await h.entry(CREATE, {
      metadata: { title: "Add a card" },
      confirmation: assessment,
    });
    expect(result.status).toBe("drafted");
    expect(h.confirmationPlan).not.toHaveBeenCalled();
    await h.tool("accept_draft", {});
    expect(h.save.mock.calls.at(-1)![1]?.metadata).toEqual({
      title: "Add a card",
      milestoneId: null,
    });
  });

  // The sweep's assembly.detach with metadata on a clean draft: it saves directly, so the metadata titles that save.
  test.each<readonly [string, object, boolean]>([
    ["a detach on a clean draft", DETACH, false],
    ["an assembly detach on a clean draft", ASSEMBLY_DETACH, false],
    ["a rebind on a dirty draft", REBIND, true],
    ["a remove on a dirty draft", REMOVE, true],
    ["an assembly remove on a dirty draft", ASSEMBLY_REMOVE, true],
  ])("%s merges its metadata into the save it makes", async (_, entry, dirty) => {
    const h = routingHarness();
    if (dirty) await h.dirty();
    const { index, result } = await h.entry(entry, { metadata: { title: "Detach the list" } });
    expect(result.status).toBe("saved");
    expect(h.save).toHaveBeenCalledTimes(1);
    expect(h.save.mock.calls[0]![1]?.metadata).toEqual({
      title: "Detach the list",
      milestoneId: null,
    });
    expect((await h.recover(index)).result).toEqual(result);
  });

  test("a marker change that leaves the draft clean keeps no metadata for a later save", async () => {
    // A rebind to the item the instance already has plans its source unchanged.
    const h = routingHarness();
    h.instances.mockResolvedValueOnce({
      kind: "planned",
      basis: "instance-basis",
      files: [{ path: "src/App.tsx", source: "export const value = 1;\n" }],
    });
    const { result } = await h.entry(REBIND, { metadata: { title: "Rebind the card" } });
    expect(result.status).toBe("unchanged");
    expect(h.save).not.toHaveBeenCalled();
    // A create drafted in a draft-only turn, then saved, carries none of the rebind's.
    const end = h.draftOnly();
    expect((await h.entry(CREATE)).result.status).toBe("drafted");
    end();
    await h.tool("accept_draft", {});
    expect(h.save.mock.calls[0]![1]?.metadata).toEqual({ milestoneId: null });
  });

  test("a detach in a draft-only turn keeps its metadata for the accept_draft that saves it", async () => {
    const h = routingHarness();
    const end = h.draftOnly();
    const { result } = await h.entry(DETACH, { metadata: { title: "Detach the card" } });
    end();
    expect(result.status).toBe("drafted");
    expect(h.save).not.toHaveBeenCalled();
    await h.tool("accept_draft", {});
    expect(h.save.mock.calls.at(-1)![1]?.metadata).toEqual({
      title: "Detach the card",
      milestoneId: null,
    });
  });

  test.each<readonly [string, object, object]>([
    ["a remove with confirmation", REMOVE, { confirmation: assessment }],
    ["a rebind with confirmation", REBIND, { confirmation: assessment }],
    ["a detach with confirmation", DETACH, { confirmation: assessment }],
    ["an assembly detach with confirmation", ASSEMBLY_DETACH, { confirmation: assessment }],
  ])(
    "%s refuses KST_SOURCE_REQUEST_INVALID naming accept_draft, and does not throw",
    async (name, entry, extra) => {
      const h = routingHarness();
      // A clean remove is a batch; every other of these routes on a clean draft too.
      if (name.includes("remove")) await h.dirty();
      const { index, result } = await h.entry(entry, extra);
      const field = Object.keys(extra)[0];
      expect(result).toMatchObject({
        status: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            message: expect.stringContaining("accept_draft"),
            repair: {
              params: {
                component: "application_write",
                reason: "request-shape",
                field,
                expected: "accept_draft",
              },
            },
          },
        ],
        entries: [{ index: 0, outcome: "refused" }],
      });
      expect(h.instances).not.toHaveBeenCalled();
      expect(h.save).not.toHaveBeenCalled();
      expect(h.validate("application_write", result)).toMatchObject({ valid: true });
      expect((await h.recover(index)).result).toEqual(result);
    },
  );

  test("metadata on any routed program write refuses naming application_write, not a tool derived from the rewritten operation", async () => {
    const target = { kind: "program", programId: "orders" } as const;
    for (const [index, operation] of [REMOVE, UPDATE, CREATE, DETACH].entries()) {
      const h = routingHarness({ target });
      const result = await h.coordinator.mutate({
        invocationId: routingInvocation(800 + index),
        attachmentKey: "conversation",
        operation: "application-write",
        routable: true,
        applicationWrite: ownApplicationWriteRequestV1(
          { operations: [operation] },
          { routable: true },
        ),
        metadata: { title: "x" },
      });
      expect(result, operation.kind).toMatchObject({
        status: "refused",
        routed: operation.kind,
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            message: PROGRAM_METADATA_REFUSAL,
            repair: {
              params: {
                component: "application_write",
                reason: "request-shape",
                field: "metadata",
              },
            },
          },
        ],
      });
    }
  });
});

describe("on a program", () => {
  const target = { kind: "program", programId: "orders" } as const;
  const assessment = {
    assessmentId: `aa2_b3:${"f".repeat(32)}` as const,
    reasons: ["destructive-change"],
  };
  const onProgram = (options: Parameters<typeof routingHarness>[0] = {}) =>
    routingHarness({ ...options, target });

  test.each<
    readonly [string, object, "prepareTemplateFills" | "prepareInstanceUpdate" | "instances"]
  >([
    ["a create", CREATE, "prepareTemplateFills"],
    ["an assembly create", ASSEMBLY_CREATE, "prepareTemplateFills"],
    ["an update", UPDATE, "prepareInstanceUpdate"],
    ["an assembly update", ASSEMBLY_UPDATE, "prepareInstanceUpdate"],
    ["a repair", REPAIR, "prepareInstanceUpdate"],
    ["a rebind", REBIND, "instances"],
    ["a remove", REMOVE, "instances"],
    ["an assembly remove", ASSEMBLY_REMOVE, "instances"],
    ["a detach", DETACH, "instances"],
    ["an assembly detach", ASSEMBLY_DETACH, "instances"],
  ])(
    "%s reaches its catalog branch on a clean draft, live and recovered",
    async (_, entry, branch) => {
      const h = onProgram();
      const { index, result } = await h.entry(entry, { target });
      expect(result, JSON.stringify(result.diagnostics)).toMatchObject({
        status: "saved",
        target,
        entries: [{ index: 0, outcome: "changed" }],
      });
      expect(h[branch]).toHaveBeenCalled();
      expect(h.prepareBatch).not.toHaveBeenCalled();
      expect(h.validate("application_write", result)).toMatchObject({ valid: true });
      expect((await h.recover(index)).result).toEqual(result);
    },
  );

  test("the draft rule holds: creates join a dirty draft and a draft-only turn, and an update refuses each", async () => {
    const dirty = onProgram();
    await dirty.dirty();
    expect((await dirty.entry(CREATE, { target })).result).toMatchObject({
      status: "drafted",
      entries: [{ outcome: "drafted" }],
    });
    expect((await dirty.entry(UPDATE, { target })).result).toMatchObject({
      status: "refused",
      diagnostics: [{ code: "KST_WORKING_DRAFT_PENDING" }],
    });
    const turn = onProgram();
    const release = turn.draftOnly();
    expect((await turn.entry(CREATE, { target })).result).toMatchObject({
      status: "drafted",
      entries: [{ outcome: "drafted" }],
    });
    expect((await turn.entry(UPDATE, { target })).result).toMatchObject({
      status: "refused",
      diagnostics: [{ code: "KST_DRAFT_TURN_WRITE_REFUSED" }],
    });
    release();
  });

  test.each<readonly [string, object]>([
    ["a non-rebind update", UPDATE],
    ["an assembly update", ASSEMBLY_UPDATE],
    ["a create", CREATE],
    ["an assembly create", ASSEMBLY_CREATE],
  ])("%s forwards confirmation: it is asked for, then relayed and saved", async (_, entry) => {
    const h = onProgram({ assessment });
    const { result: held } = await h.entry(entry, { target });
    expect(held).toMatchObject({ status: "confirmation-required", confirmation: assessment });
    expect(h.save).not.toHaveBeenCalled();
    const { result: saved } = await h.entry(entry, { target, confirmation: assessment });
    expect(h.confirmationPlan).toHaveBeenCalledTimes(1);
    expect(saved).toMatchObject({ status: "saved", entries: [{ outcome: "changed" }] });
    expect(h.save).toHaveBeenCalledTimes(1);
  });

  test.each<readonly [string, object]>([
    ["a create", CREATE],
    ["an assembly create", ASSEMBLY_CREATE],
    ["an update", UPDATE],
    ["an assembly update", ASSEMBLY_UPDATE],
    ["a repair", REPAIR],
    ["a rebind", REBIND],
    ["a remove", REMOVE],
    ["an assembly remove", ASSEMBLY_REMOVE],
    ["a detach", DETACH],
    ["an assembly detach", ASSEMBLY_DETACH],
  ])(
    "metadata on %s refuses KST_SOURCE_REQUEST_INVALID naming application_write",
    async (_, entry) => {
      const h = onProgram();
      const { result } = await h.entry(entry, { target, metadata: { title: "x" } });
      expect(result).toMatchObject({
        status: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            message: PROGRAM_METADATA_REFUSAL,
            repair: {
              params: {
                component: "application_write",
                reason: "request-shape",
                field: "metadata",
              },
            },
          },
        ],
      });
      expect(h.save).not.toHaveBeenCalled();
    },
  );

  test.each<readonly [string, object]>([
    ["a remove", REMOVE],
    ["an assembly remove", ASSEMBLY_REMOVE],
    ["a rebind", REBIND],
    ["a detach", DETACH],
    ["an assembly detach", ASSEMBLY_DETACH],
  ])(
    "%s with confirmation refuses KST_SOURCE_REQUEST_INVALID naming accept_draft",
    async (_, entry) => {
      const h = onProgram({ assessment });
      const { result } = await h.entry(entry, { target, confirmation: assessment });
      expect(result).toMatchObject({
        status: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            message: expect.stringContaining("accept_draft"),
            repair: {
              params: {
                component: "application_write",
                reason: "request-shape",
                field: "confirmation",
                expected: "accept_draft",
              },
            },
          },
        ],
      });
      expect(h.instances).not.toHaveBeenCalled();
      expect(h.save).not.toHaveBeenCalled();
    },
  );

  test.each<readonly [string, readonly object[], number]>([
    ["a routed kind with area", [{ ...CREATE, area: "billing" }], 0],
    ["a batch holding a routed kind with area", [TAG, { ...CREATE, area: "billing" }], 0],
    ["two routed entries", [CREATE, UPDATE], 1],
    ["an area entry", [TAG], 0],
  ])("%s refuses unsupported-operation before the host", async (_, operations, index) => {
    const h = onProgram();
    expect(await h.write({ target, operations })).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: {
            params: {
              component: "application_write",
              reason: "unsupported-operation",
              field: `operations[${index}]`,
              index,
            },
          },
        },
      ],
    });
    for (const planner of [
      h.prepareBatch,
      h.prepareTemplateFills,
      h.prepareInstanceUpdate,
      h.instances,
    ])
      expect(planner).not.toHaveBeenCalled();
  });
});

describe("dryRun", () => {
  const assessment = {
    assessmentId: `aa2_b3:${"1".repeat(32)}` as const,
    reasons: ["removes-authored-objects"],
  };
  const SETTLE = "Settle the draft with accept_draft or discard_draft to dry-run it as a batch.";
  const WRITE = "Send it without dryRun to apply it.";
  const PROGRAM_HINT =
    "On a program, assess a source change with apply_patch or source_edit dryRun.";
  /** Two entries are never routed, so on a dirty draft or a draft-only turn they refuse as a batch. */
  const BATCH = [CREATE, TAG];
  const dry = (operations: readonly object[], extra: object = {}) => ({
    dryRun: true,
    operations,
    ...extra,
  });
  /** Calls `work` and requires the stored state, draft and adapter writes to be the same after it. */
  const unchanging = async <T>(h: ReturnType<typeof routingHarness>, work: () => Promise<T>) => {
    const state = await h.backing.read();
    const draft = await h.backing.read().then((row) => row?.drafts);
    const saves = h.save.mock.calls.length;
    const value = await work();
    expect(await h.backing.read()).toEqual(state);
    expect((await h.backing.read())?.drafts).toEqual(draft);
    expect(h.save).toHaveBeenCalledTimes(saves);
    return value;
  };

  test("a clean batch stops where it would save, and the same id still writes", async () => {
    const h = routingHarness();
    const result = await unchanging(h, () => h.write(dry([CREATE]), 900));
    expect(result, JSON.stringify(result)).toMatchObject({
      outcome: "previewed",
      entries: [{ index: 0, outcome: "changed" }],
      confirmation: { required: false },
      diagnostics: [],
    });
    expect(result).not.toHaveProperty("status");
    expect(result).not.toHaveProperty("savedBasis");
    expect(h.validate("application_write", result).valid).toBe(true);
    // Nothing held: its plan is released, and no record answers for its id.
    expect(h.releasePrepared).toHaveBeenCalledTimes(1);
    expect(h.releasePrepared).toHaveBeenCalledWith({ batch: true });
    expect(await h.coordinator.recover(routingInvocation(900))).toBeNull();
    expect(await h.recover(900)).toMatchObject({ outcome: "unknown-invocation", result: null });
    const saved = await h.write({ operations: [CREATE] }, 900);
    expect(saved).toMatchObject({ status: "saved" });
    expect(saved.entries).toEqual(result.entries);
    expect(h.save).toHaveBeenCalledTimes(1);
  });

  test("it is never answered from a stored write, and leaves that write's record", async () => {
    const h = routingHarness();
    const saved = await h.write({ operations: [CREATE] }, 901);
    const before = await h.backing.read();
    expect(await h.write(dry([CREATE]), 901)).toMatchObject({ outcome: "previewed" });
    expect(await h.backing.read()).toEqual(before);
    expect((await h.recover(901)).result).toEqual(saved);
  });

  test("dryRun false fingerprints as the write itself, and any other value refuses", async () => {
    const h = routingHarness();
    const saved = await h.write({ dryRun: false, operations: [CREATE] }, 902);
    expect(saved).toMatchObject({ status: "saved" });
    expect(await h.write({ operations: [CREATE] }, 902)).toEqual(saved);
    expect(h.save).toHaveBeenCalledTimes(1);
    expect(await h.write({ dryRun: "true", operations: [CREATE] }, 903)).toMatchObject({
      outcome: "refused",
      diagnostics: [
        { code: "KST_SOURCE_REQUEST_INVALID", repair: { params: { field: "dryRun" } } },
      ],
    });
    expect(h.save).toHaveBeenCalledTimes(1);
  });

  test("a host that cannot dry-run refuses instead of writing", async () => {
    const h = routingHarness();
    const { dryRunApplicationWrite: _absent, ...host } = h.host;
    const surface = createSourceTargetToolSurfaceV1({ host });
    const result = await surface.call("application_write", dry([CREATE]) as never, {
      revision: 1,
      transport: "mcp",
      invocationId: routingInvocation(904),
      attachment: { revision: 1, client: "pi", key: "conversation" },
    });
    expect((result as { structuredContent: unknown }).structuredContent).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_INTERNAL_FAULT" }],
    });
    expect(h.save).not.toHaveBeenCalled();
  });

  test("a batch that refuses or changes nothing answers as the write, and records neither", async () => {
    const h = routingHarness();
    const refused = {
      kind: "refused" as const,
      diagnostics: [
        {
          code: "KST_SOURCE_TARGET_NOT_FOUND",
          fault: "user" as const,
          message: "no such node",
          repair: { id: "reread-source-basis", params: { reason: "missing-target" } },
        },
      ],
      entries: [{ index: 1, outcome: "refused" as const }],
    };
    const unchanged = {
      kind: "unchanged" as const,
      entries: [{ changed: false }, { changed: false }],
    };
    for (const [prepared, outcome] of [
      [refused, "refused"],
      [unchanged, "unchanged"],
    ] as const) {
      h.prepareBatch.mockResolvedValueOnce(prepared as never);
      const assessed = await unchanging(h, () => h.write(dry(BATCH)));
      h.prepareBatch.mockResolvedValueOnce(prepared as never);
      const written = await h.write({ operations: BATCH });
      expect(assessed.outcome, JSON.stringify(assessed)).toBe(outcome);
      expect(written.status).toBe(outcome);
      expect(assessed.diagnostics).toEqual(written.diagnostics);
      expect(assessed.entries).toEqual(written.entries);
      expect(assessed).not.toHaveProperty("confirmation");
      expect(h.validate("application_write", assessed).valid).toBe(true);
    }
    expect(h.releasePrepared).not.toHaveBeenCalled();
  });

  test("a stale basis refuses as the write does, and records nothing", async () => {
    const h = routingHarness();
    const { basis } = await h.coordinator.observe("conversation");
    h.advanceHead();
    const request = {
      invocationId: routingInvocation(905),
      attachmentKey: "conversation",
      basis,
      applicationWrite: { operations: [CREATE] } as never,
    };
    const assessed = await unchanging(h, () => h.coordinator.dryRunApplicationWrite(request));
    const written = await h.coordinator.mutate({ ...request, operation: "application-write" });
    expect(assessed).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_SOURCE_TARGET_STALE" }],
    });
    expect(assessed.diagnostics).toEqual(written.diagnostics);
    expect(h.prepareBatch).not.toHaveBeenCalled();
  });

  test.each([
    [
      "a dirty draft",
      "KST_WORKING_DRAFT_PENDING",
      (h: ReturnType<typeof routingHarness>) => h.dirty(),
    ],
    [
      "a draft-only turn",
      "KST_DRAFT_TURN_WRITE_REFUSED",
      async (h: ReturnType<typeof routingHarness>) => {
        h.draftOnly();
      },
    ],
  ])("a batch on %s refuses %s as the write does", async (_, code, arrange) => {
    const h = routingHarness();
    await arrange(h);
    const assessed = await unchanging(h, () => h.write(dry(BATCH)));
    const written = await h.write({ operations: BATCH });
    expect(assessed, JSON.stringify(assessed)).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code }],
    });
    expect(written).toMatchObject({ status: "refused" });
    expect(assessed.diagnostics).toEqual(written.diagnostics);
    expect(h.prepareBatch).not.toHaveBeenCalled();
  });

  test.each([
    ["a create on a dirty draft", CREATE, "dirty", "drafted", SETTLE],
    ["a create in a draft-only turn", CREATE, "draft-only", "drafted", WRITE],
    ["a clean repair", REPAIR, "clean", "saved", WRITE],
    ["a clean detach", DETACH, "clean", "saved", WRITE],
    ["a remove on a dirty draft", REMOVE, "dirty", "saved", SETTLE],
  ] as const)(
    "%s refuses KST_SOURCE_REQUEST_INVALID before anything joins the draft, and then writes",
    async (_, entry, where, status, next) => {
      const h = routingHarness();
      if (where === "dirty") await h.dirty();
      if (where === "draft-only") h.draftOnly();
      const draft = await h.draft();
      const refused = await unchanging(h, () => h.write(dry([entry]), 906));
      expect(refused, JSON.stringify(refused)).toMatchObject({
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            repair: {
              id: "fix-source-request",
              params: {
                component: "application_write",
                reason: "unsupported-operation",
                field: "dryRun",
              },
            },
          },
        ],
      });
      expect(refused.diagnostics[0].message).toBe(
        `${entry.kind} cannot be dry-run: it may join the draft or write a program. Nothing changed. ${next}`,
      );
      expect(h.validate("application_write", refused).valid).toBe(true);
      expect(await h.draft()).toEqual(draft);
      expect(h.instances).not.toHaveBeenCalled();
      expect(h.prepareTemplateFills).not.toHaveBeenCalled();
      expect(h.prepareInstanceUpdate).not.toHaveBeenCalled();
      expect(h.prepare).not.toHaveBeenCalled();
      const written = await h.write({ operations: [entry] }, 906);
      expect(written, JSON.stringify(written)).toMatchObject({ status });
    },
  );

  test("on a program a routable entry refuses KST_SOURCE_REQUEST_INVALID, and an unnamed target creates nothing", async () => {
    const target = { kind: "program", programId: "demo" } as const;
    const h = routingHarness({ target });
    const refused = await unchanging(h, () => h.write(dry([CREATE], { target })));
    expect(refused).toMatchObject({
      outcome: "refused",
      diagnostics: [
        { code: "KST_SOURCE_REQUEST_INVALID", repair: { params: { field: "dryRun" } } },
      ],
    });
    expect(refused.diagnostics[0].message).toContain(`Nothing changed. ${PROGRAM_HINT}`);
    expect(h.prepareTemplateFills).not.toHaveBeenCalled();
    const unnamed = await h.write(dry([CREATE], { target: { kind: "program" } }));
    expect(unnamed).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }],
    });
    expect(unnamed.diagnostics[0].message).toContain("Nothing changed.");
    expect(h.prepareTemplateFills).not.toHaveBeenCalled();
    // One a program never takes refuses at the tool, and says the same only as a dry run.
    const batch = await h.write(dry(BATCH, { target }));
    expect(batch.diagnostics[0].message).toContain(`Nothing changed. ${PROGRAM_HINT}`);
    const written = await h.write({ operations: BATCH, target });
    expect(written.diagnostics[0].code).toBe(batch.diagnostics[0].code);
    expect(written.diagnostics[0].message).not.toContain("Nothing changed");
  });

  describe("a plan that needs confirmation", () => {
    test("reports it with the entries, gives nothing to relay, and holds nothing", async () => {
      const h = routingHarness({ assessment });
      const assessed = await unchanging(h, () => h.write(dry([CREATE]), 910));
      expect(assessed, JSON.stringify(assessed)).toMatchObject({
        outcome: "previewed",
        entries: [{ index: 0, outcome: "changed" }],
        confirmation: { required: true, reasons: assessment.reasons },
      });
      expect(assessed.confirmation).not.toHaveProperty("assessmentId");
      expect(h.validate("application_write", assessed).valid).toBe(true);
      expect(h.releasePrepared).toHaveBeenCalledTimes(1);
      // The write under the same id asks, as it would have.
      expect(await h.write({ operations: [CREATE] }, 910)).toMatchObject({
        status: "confirmation-required",
        confirmation: assessment,
      });
    });

    test("a matching confirmation reads as no ask, is not consumed, and still saves", async () => {
      const h = routingHarness({ assessment });
      const assessed = await unchanging(h, () =>
        h.write(dry([CREATE], { confirmation: assessment }), 911),
      );
      expect(assessed, JSON.stringify(assessed)).toMatchObject({
        outcome: "previewed",
        confirmation: { required: false },
        diagnostics: [],
      });
      expect(h.confirmationPlan).not.toHaveBeenCalled();
      expect(h.save).not.toHaveBeenCalled();
      expect(await h.write({ operations: [CREATE], confirmation: assessment }, 911)).toMatchObject({
        status: "saved",
      });
      expect(h.confirmationPlan).toHaveBeenCalledTimes(1);
    });

    test("another confirmation asks with the write's KST_CONFIRMATION_STALE, and one with nothing to approve refuses", async () => {
      const h = routingHarness({ assessment });
      const stale = { ...assessment, reasons: ["other"] };
      const assessed = await unchanging(h, () => h.write(dry([CREATE], { confirmation: stale })));
      const written = await h.write({ operations: [CREATE], confirmation: stale });
      expect(assessed).toMatchObject({
        outcome: "previewed",
        confirmation: { required: true, reasons: assessment.reasons },
        diagnostics: [{ code: "KST_CONFIRMATION_STALE" }],
      });
      expect(written).toMatchObject({ status: "confirmation-required" });
      expect(assessed.diagnostics).toEqual(written.diagnostics);
      const plain = routingHarness();
      const refused = await unchanging(plain, () =>
        plain.write(dry([CREATE], { confirmation: assessment })),
      );
      const plainWritten = await plain.write({ operations: [CREATE], confirmation: assessment });
      expect(refused).toMatchObject({
        outcome: "refused",
        diagnostics: [{ code: "KST_CONFIRMATION_STALE" }],
      });
      expect(refused.diagnostics).toEqual(plainWritten.diagnostics);
      expect(plain.releasePrepared).toHaveBeenCalledTimes(2);
    });

    test("what the save itself asks, rows and renames, is not predicted", async () => {
      const h = routingHarness();
      h.save.mockResolvedValueOnce({
        kind: "confirmation-required",
        confirmation: {
          operationId: routingInvocation(912),
          assessmentId: assessment.assessmentId,
          reasons: [],
          misfits: [
            {
              id: "enum/notes/kind/old",
              kind: "enum",
              entity: "notes",
              field: "kind",
              value: "old",
              rows: 1,
              options: [{ action: "map-value", to: "new", rows: 1 }],
            },
          ],
        },
      } as never);
      expect(await h.write(dry([CREATE]))).toMatchObject({ confirmation: { required: false } });
      expect(await h.coordinator.inspectConfirmations()).toEqual([]);
      const written = await h.write({ operations: [CREATE] }, 912);
      expect(written, JSON.stringify(written)).toMatchObject({
        status: "confirmation-required",
      });
      expect(await h.coordinator.inspectConfirmations()).toHaveLength(1);
    });
  });

  test("a save whose reply was lost after its commit answers saved from the commit point, and recovers so", async () => {
    const h = routingHarness();
    h.faults.next = "after";
    expect(await h.write({ operations: [CREATE] }, 913)).toMatchObject({ status: "saved" });
    const saves = h.save.mock.calls.length;
    // The dry run previews on the saved head, saving nothing.
    expect(await h.write(dry([CREATE]))).toMatchObject({ outcome: "previewed" });
    expect(h.save).toHaveBeenCalledTimes(saves);
    expect(await h.recover(913)).toMatchObject({ result: { status: "saved" } });
  });

  test("a head that moved with no source change is assessed on the new head, without taking it", async () => {
    const h = routingHarness();
    const draft = await h.draft();
    h.advanceHead();
    const before = await h.backing.read();
    const assessed = await h.write(dry([CREATE]));
    expect(assessed).toMatchObject({ outcome: "previewed", draft });
    expect(await h.backing.read()).toEqual(before);
    expect(await h.write({ operations: [CREATE] })).toMatchObject({
      status: "saved",
      draft: { generation: draft.generation + 2 },
    });
  });

  test("a result over the bound sheds modules as a save does, and stays previewed", async () => {
    const h = routingHarness();
    h.prepareBatch.mockResolvedValueOnce({
      kind: "prepared",
      plan: { batch: true },
      entries: [{ changed: true }],
      modules: [
        {
          path: "src/Card.tsx",
          change: "created",
          lineCount: 1,
          utf8Bytes: 70_000,
          text: "x".repeat(70_000),
        },
      ],
    } as never);
    const result = await h.write(dry([CREATE]));
    expect(result, JSON.stringify(result).slice(0, 400)).toMatchObject({
      outcome: "previewed",
      entries: [{ index: 0, outcome: "changed" }],
      omitted: { fields: ["modules"] },
    });
    expect(h.validate("application_write", result).valid).toBe(true);
  });

  test("an entry over the bound keeps what a save keeps, and still says it previewed", async () => {
    const h = routingHarness();
    h.prepareBatch.mockResolvedValueOnce({
      kind: "prepared",
      plan: { batch: true },
      entries: [
        {
          changed: true,
          instance: { id: "i:k1" },
          removal: {
            instances: ["i:k1"],
            declarations: Array.from({ length: 4000 }, (_, index) => ({
              instance: "i:k1",
              path: `src/module-${index}.tsx`,
              name: `Declaration${index}`,
            })),
            routes: [],
            collections: [],
            kept: [],
            deadLinks: [],
          },
        },
      ],
    } as never);
    const result = await h.write(dry([CREATE]));
    expect(result, JSON.stringify(result).slice(0, 400)).toMatchObject({
      outcome: "previewed",
      confirmation: { required: false },
      entries: [{ index: 0, outcome: "changed", instance: { id: "i:k1" } }],
    });
    expect(result.entries[0]).not.toHaveProperty("removal");
    expect(result.omitted.fields).toContain("entries[0].removal");
    expect(h.validate("application_write", result).valid).toBe(true);
  });

  test("a refusal over the bound keeps a diagnostic, shedding its entries before its last row", async () => {
    const h = routingHarness();
    const row = (index: number) => ({
      code: "KST_SOURCE_TARGET_NOT_FOUND",
      fault: "user" as const,
      message: `${index}: ${"no such node ".repeat(3200)}`,
      repair: { id: "reread-source-basis", params: { reason: "missing-target" } },
    });
    h.prepareBatch.mockResolvedValueOnce({
      kind: "refused",
      diagnostics: [row(0), row(1), row(2)],
      entries: Array.from({ length: 1500 }, (_, index) => ({ index, outcome: "refused" })),
    } as never);
    const result = await h.write(dry(BATCH));
    expect(result, JSON.stringify(result).slice(0, 300)).toMatchObject({ outcome: "refused" });
    expect(result.diagnostics).toHaveLength(1);
    expect(result.omitted.diagnostics).toBe(2);
    expect(result).not.toHaveProperty("entries");
    expect(result.omitted.fields).toContain("entries");
    expect(h.validate("application_write", result).valid).toBe(true);
  });

  test("the fill log hears of a write's modules and not a dry run's", async () => {
    const h = routingHarness();
    const prepared = {
      kind: "prepared",
      plan: { batch: true },
      entries: [{ changed: true }],
      modules: [
        {
          path: "src/Card.tsx",
          change: "created",
          lineCount: 1,
          utf8Bytes: 2,
          text: "x\n",
          continues: false,
        },
      ],
    } as never;
    h.prepareBatch.mockResolvedValueOnce(prepared);
    expect((await h.write(dry([CREATE]))).modules).toHaveLength(1);
    expect(h.observeModules).not.toHaveBeenCalled();
    h.prepareBatch.mockResolvedValueOnce(prepared);
    await h.write({ operations: [CREATE] });
    expect(h.observeModules).toHaveBeenCalledTimes(1);
  });

  test("the module changes a save would report come back whole under the bound", async () => {
    const h = routingHarness();
    const modules = [
      {
        path: "src/Card.tsx",
        change: "created",
        lineCount: 1,
        utf8Bytes: 2,
        text: "x\n",
        shownLines: 1,
        continues: false,
      },
    ];
    h.prepareBatch.mockResolvedValueOnce({
      kind: "prepared",
      plan: { batch: true },
      entries: [{ changed: true }],
      modules,
    } as never);
    const result = await h.write(dry([CREATE]));
    expect(result.modules).toEqual(modules);
    expect(h.validate("application_write", result).valid).toBe(true);
  });
});
