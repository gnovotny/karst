// @vitest-environment jsdom
import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, test } from "vitest";

import { DetailList } from "../src/solid/composite/detail-list";
import { pluralLabel, readableLabel } from "../src/readable-label";
import { mount, tick } from "./solid-harness";

const mounted: Array<{ dispose: () => void }> = [];
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
});

describe("DetailList", () => {
  test("shows every field but id and reserved _ keys, with readable labels and table value formatting", async () => {
    const m = mount(() => (
      <DetailList
        record={{
          id: "r1",
          name: "Ada",
          count: 0,
          enabled: false,
          due: new Date("2026-10-04T00:00:00.000Z"),
          missing: null,
          absent: undefined,
          object: { id: "x" },
          prepMinutes: 5,
          _labels: {},
          _label: "Ada",
        }}
      />
    ));
    mounted.push(m);
    flush();
    await tick();
    expect([...m.host.querySelectorAll("dt")].map((node) => node.textContent)).toEqual([
      "Name",
      "Count",
      "Enabled",
      "Due",
      "Missing",
      "Absent",
      "Object",
      "Prep minutes",
    ]);
    expect([...m.host.querySelectorAll("dd")].map((node) => node.textContent)).toEqual([
      "Ada",
      "0",
      "No",
      "Oct 4, 2026",
      "",
      "",
      '{"id":"x"}',
      "5",
    ]);
  });

  test("uses selected field labels and follows record changes and the missing-record state", async () => {
    const [record, setRecord] = createSignal<{ name: string; status: string } | null>({
      name: "Ada",
      status: "Active",
    });
    const m = mount(() => (
      <DetailList
        record={record()}
        fields={[
          { key: "status", label: "Current status" },
          { key: "name", label: "Name" },
        ]}
        emptyText="Choose a record"
      />
    ));
    mounted.push(m);
    const settle = async () => {
      flush();
      await tick();
    };
    await settle();
    expect([...m.host.querySelectorAll("dt")].map((node) => node.textContent)).toEqual([
      "Current status",
      "Name",
    ]);
    expect([...m.host.querySelectorAll("dd")].map((node) => node.textContent)).toEqual([
      "Active",
      "Ada",
    ]);
    setRecord({ name: "Bea", status: "Archived" });
    await settle();
    expect([...m.host.querySelectorAll("dd")].map((node) => node.textContent)).toEqual([
      "Archived",
      "Bea",
    ]);
    setRecord(null);
    await settle();
    expect(m.host.textContent).toBe("Choose a record");
    expect(m.host.querySelector("dt")).toBeNull();
    setRecord({ name: "Cleo", status: "Active" });
    await settle();
    expect([...m.host.querySelectorAll("dd")].map((node) => node.textContent)).toEqual([
      "Active",
      "Cleo",
    ]);
  });

  test("uses the default empty state for missing records and empty field lists", async () => {
    const m = mount(() => (
      <>
        <DetailList record={undefined} />
        <DetailList record={{ name: "Ada" }} fields={[]} />
      </>
    ));
    mounted.push(m);
    flush();
    await tick();
    expect(m.host.textContent).toBe("No record selected.No record selected.");
    expect(m.host.querySelector("dd")).toBeNull();
  });
});

describe("readableLabel", () => {
  test("splits camelCase, separators and acronyms, keeping an acronym's case and plural, and letters with digits", () => {
    const cases: Array<[string, string]> = [
      ["dueDate", "Due date"],
      ["first_name", "First name"],
      ["kebab-case", "Kebab case"],
      ["owner", "Owner"],
      ["createdAtUTC", "Created at UTC"],
      ["HTTPServer", "HTTP server"],
      ["userID", "User ID"],
      ["pdfURLs", "Pdf URLs"],
      ["IDs", "IDs"],
      ["OSes", "OSes"],
      ["line2", "Line2"],
      ["line2Total", "Line2 total"],
      ["2fa", "2fa"],
      ["2FA", "2FA"],
      ["a1b", "A1b"],
      ["HTML5Parser", "HTML5 parser"],
      ["MP3Player", "MP3 player"],
      ["HTML5", "HTML5"],
      ["prénom", "Prénom"],
      ["_id", "Id"],
    ];
    expect(cases.map(([name]) => readableLabel(name))).toEqual(cases.map(([, label]) => label));
  });
});

describe("pluralLabel", () => {
  test("pluralizes the readable label's last word by plain English rules; a label ending in s stays", () => {
    const cases: Array<[string, string]> = [
      ["task", "Tasks"],
      ["dueDate", "Due dates"],
      ["inbox", "Inboxes"],
      ["quiz", "Quizes"],
      ["batch", "Batches"],
      ["wish", "Wishes"],
      ["category", "Categories"],
      ["day", "Days"],
      ["tasks", "Tasks"],
      ["status", "Status"],
      ["userID", "User IDs"],
      ["pdfURLs", "Pdf URLs"],
      ["line2", "Line2s"],
      // The last word's irregular plural, and nouns whose plural is themselves.
      ["person", "People"],
      ["salesPerson", "Sales people"],
      ["child", "Children"],
      ["people", "People"],
      ["equipment", "Equipment"],
      ["staff", "Staff"],
      ["rentalEquipment", "Rental equipment"],
      ["fishTank", "Fish tanks"],
    ];
    expect(cases.map(([name]) => pluralLabel(name))).toEqual(cases.map(([, label]) => label));
  });
});
