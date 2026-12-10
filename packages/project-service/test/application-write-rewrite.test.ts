import { describe, expect, test } from "vitest";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import {
  applicationWriteRewriteMessageV1,
  applicationWriteRewrittenNoticesV1,
  ownApplicationWriteRewriteRowsV1,
} from "@karst/authoring-surface/application-write-rewrite";
import {
  applicationWriteRefusalSiteV1,
  applicationWriteRewriteRowV1,
  applicationWriteRewrittenV1,
  chainedRewriteV1,
  rewriteParamsV1,
  withoutRewriteV1,
  type ApplicationWriteRewriteV1,
} from "../src/application-write-rewrite.js";

const refusal = (rewrite?: ApplicationWriteRewriteV1): GateDiagnostic => ({
  code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
  fault: "user",
  message: "refused",
  repair: {
    id: "fix-template-fill",
    params: {
      slot: "list/filterPresets",
      ...(rewrite === undefined ? {} : rewriteParamsV1(rewrite)),
    },
  },
});
const sent = {
  kind: "literal",
  value: [{ label: "Unfilled", conditions: [{ v: { equals: null } }] }],
};
const applied = {
  kind: "literal",
  value: [{ label: "Unfilled", conditions: [{ v: { exists: false } }] }],
};
const presets: ApplicationWriteRewriteV1 = {
  rule: "filter-preset-exists",
  sent,
  applied,
  text: "a test reading",
};
const update = (filterPresets: unknown, id = "i:a") => ({
  kind: "instance.update",
  id,
  changes: { fills: { list: { kind: "child-template", fills: { filterPresets } } } },
});

describe("a write planned in a refusal's one reading", () => {
  test("replaces the one occurrence of the sent value, by value and not member order", () => {
    const reordered = { value: sent.value, kind: "literal" };
    expect(applicationWriteRewrittenV1([update(reordered)], [refusal(presets)])).toEqual({
      operations: [update(applied)],
      rewrite: presets,
      site: applicationWriteRefusalSiteV1(refusal()),
      entry: 0,
    });
    // The entry it changed, among others.
    expect(
      applicationWriteRewrittenV1([update(applied, "i:b"), update(sent)], [refusal(presets)])
        ?.entry,
    ).toBe(1);
  });

  test("keeps the refusal when the value occurs twice or not at all, or no refusal names a reading", () => {
    expect(
      applicationWriteRewrittenV1([update(sent), update(sent, "i:b")], [refusal(presets)]),
    ).toBeUndefined();
    expect(applicationWriteRewrittenV1([update(applied)], [refusal(presets)])).toBeUndefined();
    expect(applicationWriteRewrittenV1([update(sent)], [refusal()])).toBeUndefined();
  });

  test("a literal fill's value alone stands for it, as a blueprint parameter takes it", () => {
    const create = { kind: "assembly.create", params: { filterPresets: sent.value } };
    expect(applicationWriteRewrittenV1([create], [refusal(presets)])?.operations).toEqual([
      { kind: "assembly.create", params: { filterPresets: applied.value } },
    ]);
    // A scalar literal is no such value: "x" may stand anywhere.
    const scalar: ApplicationWriteRewriteV1 = {
      sent: { kind: "literal", value: "x" },
      applied: { kind: "field-path", path: ["x"] },
      rule: "field-path",
      text: "r",
    };
    expect(
      applicationWriteRewrittenV1([{ kind: "a", params: { field: "x" } }], [refusal(scalar)]),
    ).toBeUndefined();
  });

  test("a members reading replaces those members of the one object that gives them", () => {
    const leaveOut: ApplicationWriteRewriteV1 = {
      sent: { pickerField: "tool" },
      applied: {},
      members: true,
      rule: "picker-field-dropped",
      text: "r",
    };
    const create = (pickerField: string) => ({
      kind: "assembly.create",
      params: { collection: "loans", pickerField },
    });
    expect(applicationWriteRewrittenV1([create("tool")], [refusal(leaveOut)])?.operations).toEqual([
      { kind: "assembly.create", params: { collection: "loans" } },
    ]);
    expect(
      applicationWriteRewrittenV1([create("tool"), create("tool")], [refusal(leaveOut)]),
    ).toBeUndefined();
    expect(applicationWriteRewrittenV1([create("toolId")], [refusal(leaveOut)])).toBeUndefined();
  });

  test("the notices print both values, and the last says what the status means for them", () => {
    const settled = [
      "The status is for the write with Applied. If the request asks for another value, send an application_write that sets it; otherwise this value is done.",
    ];
    const refused = [
      "Nothing was saved. Send the write again with Applied in place of Sent, plus the fix the refusal asks for.",
    ];
    const lines = (status: "refused" | "settled", ...rewrites: ApplicationWriteRewriteV1[]) =>
      applicationWriteRewrittenNoticesV1(rewrites.map(applicationWriteRewriteRowV1), status).map(
        (row) => row.message.split("\n"),
      );
    const shown = [
      "Karst changed one value of this write: a test reading.",
      `Sent: ${JSON.stringify(sent)}`,
      `Applied: ${JSON.stringify(applied)}`,
    ];
    expect(lines("settled", presets)).toEqual([[...shown, ...settled]]);
    // A rewrite that is no one value's change names its own heading.
    expect(
      applicationWriteRewriteMessageV1({
        heading: "Karst reordered this write",
        text: "entries 1, 0",
        sent: [1],
        applied: [0],
      }).split("\n")[0],
    ).toBe("Karst reordered this write: entries 1, 0.");
    // One last line per result, after the last notice.
    expect(lines("refused", presets, presets)).toEqual([shown, [...shown, ...refused]]);
    // The entry order has its own last line, on a refusal only; the value line goes after the last value.
    const order = {
      reason: "entry-order" as const,
      message: "Karst ran the entries in another order.",
    };
    const both = (status: "refused" | "settled") =>
      applicationWriteRewrittenNoticesV1(
        [order, applicationWriteRewriteRowV1(presets)],
        status,
      ).map((row) => row.message.split("\n"));
    expect(both("settled")).toEqual([[order.message], [...shown, ...settled]]);
    expect(both("refused")).toEqual([
      [
        order.message,
        "Nothing was saved. Send the write again with the fix the refusal asks for; Karst orders the entries again.",
      ],
      [...shown, ...refused],
    ]);
    expect(
      applicationWriteRewrittenNoticesV1([order], "settled").map((row) => row.message),
    ).toEqual([order.message]);
    const leaveOut = {
      rule: "picker-field-dropped",
      sent: { pickerField: "tool" },
      applied: {},
      members: true,
      text: "r",
    } as const;
    expect(lines("settled", leaveOut)[0]![2]).toBe("Applied: {} (pickerField left out)");
    // The notice's params name only the rule.
    expect(
      applicationWriteRewrittenNoticesV1([applicationWriteRewriteRowV1(presets)], "settled"),
    ).toMatchObject([
      {
        code: "KST_APPLICATION_WRITE_REWRITTEN",
        repair: { id: "check-rewritten-write", params: { reason: "filter-preset-exists" } },
      },
    ]);
  });

  test("a rewrite of the value the last one applied reads as one rewrite of the sent value", () => {
    const rule = "child-slot" as const;
    const first = { rule, sent: { a: 1 }, applied: { b: { c: 1 } }, text: "one" };
    expect(
      chainedRewriteV1(first, { rule, sent: { c: 1 }, applied: { d: 1 }, text: "two" }),
    ).toEqual({ rule, sent: { a: 1 }, applied: { b: { d: 1 } }, text: "one; two" });
    // Another rule's rewrite of it joins too, under the first rule; a value the last rewrite did
    // not apply is its own rewrite.
    expect(
      chainedRewriteV1(first, { rule: "field-path", sent: { c: 1 }, applied: {}, text: "two" }),
    ).toEqual({ rule, sent: { a: 1 }, applied: { b: {} }, text: "one; two" });
    expect(
      chainedRewriteV1(first, { rule, sent: { e: 1 }, applied: {}, text: "two" }),
    ).toBeUndefined();
  });

  test("a refusal's site is its code and the field or slot it names; the refusal shown leaves out its reading", () => {
    expect(applicationWriteRefusalSiteV1(refusal(presets))).toBe(
      applicationWriteRefusalSiteV1(refusal()),
    );
    expect(applicationWriteRefusalSiteV1(refusal())).not.toBe(
      applicationWriteRefusalSiteV1({ ...refusal(), code: "KST_TEMPLATE_FILL_TYPE_MISMATCH" }),
    );
    // The same slot of another entry's instance, or of another entry, is another site.
    const at = (params: object): GateDiagnostic => ({
      ...refusal(),
      repair: { id: "fix-template-fill", params: { slot: "list/filterPresets", ...params } },
    });
    expect(applicationWriteRefusalSiteV1(at({ id: "i:a" }))).not.toBe(
      applicationWriteRefusalSiteV1(at({ id: "i:b" })),
    );
    expect(applicationWriteRefusalSiteV1(at({ index: 0 }))).not.toBe(
      applicationWriteRefusalSiteV1(at({ index: 1 })),
    );
    expect(withoutRewriteV1(refusal(presets))).toEqual(refusal());
    // A refusal naming a rule outside the set names no reading.
    expect(
      applicationWriteRewrittenV1(
        [update(sent)],
        [refusal({ ...presets, rule: "other" } as unknown as ApplicationWriteRewriteV1)],
      ),
    ).toBeUndefined();
    const row = applicationWriteRewriteRowV1(presets);
    expect(ownApplicationWriteRewriteRowsV1([row])).toEqual([row]);
    for (const bad of [{ ...row, reason: "other" }, { ...row, sent }, { reason: row.reason }])
      expect(() => ownApplicationWriteRewriteRowsV1([bad])).toThrow(TypeError);
    // A row the tool reads before planning is stored like a validator's.
    expect(ownApplicationWriteRewriteRowsV1([{ ...row, reason: "self-reference" }])).toEqual([
      { ...row, reason: "self-reference" },
    ]);
  });
});
